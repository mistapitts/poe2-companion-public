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
const { TRADE_TITLE_RE } = require('./trade-title');
const { adoptOldSourceData } = require('./old-source-data');
const { createSettingsFile } = require('./settings-file');
const { createClipboardIo } = require('./clipboard-io');
const { waitForScreenSnip } = require('./screen-snip');
const { WindowsInputBridge } = require('./win-input');
const { OVERLAY_TITLE_RE, TradeBrowserManager } = require('./trade-browser');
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
const { noteCharacterLevel } = require('./character-restart');
const { normalizeQueryType } = require('../hub/coach-sim-schema');
const {
  isSafeTownOrHideout,
  detectPoe2PausedFromOcrText,
  findOpenGamePanel,
  computeAutoPauseCropRects,
} = require('./pause-guard');
const {
  ASK_HOTKEY_DEFAULTS,
  canonicalHotkey,
  detectPoe2WasdMode,
  detectInventoryKey,
  detectPoe2BoundFunctionKeys,
  resolveAskHotkeys,
  resolveEffectivePriceCheckHotkey,
  normalizePriceCheckHotkey,
  formatHotkeyDisplay,
} = require('./wasd-guard');
const { createShortcutRegistry } = require('./shortcut-registry');
const { createReleaseInstaller } = require('./tray-revert');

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
      else if (acceptedServicesStarted) openDrawerWithGen('ask');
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

let overlayOpenGen = 0;
function nextOverlayOpenGen() {
  overlayOpenGen += 1;
  return overlayOpenGen;
}
function openDrawerWithGen(tab) {
  newestOpenRequest += 1;
  const openGen = nextOverlayOpenGen();
  dispatchToRenderer('overlay:open-drawer', { tab, openGen });
}

function getOverlayHwndDecimal() {
  try {
    if (!mainWindow || mainWindow.isDestroyed() || typeof mainWindow.getNativeWindowHandle !== 'function') return '';
    const buf = mainWindow.getNativeWindowHandle();
    if (!Buffer.isBuffer(buf) || (buf.length !== 8 && buf.length !== 4)) return '';
    return buf.length === 8 ? buf.readBigUInt64LE(0).toString() : String(buf.readUInt32LE(0));
  } catch {
    return '';
  }
}

function recordFocusBreadcrumb(event, extra = {}) {
  try {
    if (!diagLog) return;
    const base = {
      modalOpen: Boolean(modalOrEditInteractive),
      returnFocus: Boolean(returnFocusToPoe2OnClose),
      focusable: Boolean(mainWindow && !mainWindow.isDestroyed() && typeof mainWindow.isFocusable === 'function' ? mainWindow.isFocusable() : false),
      ...extra,
    };
    if (typeof winInput?.getFocusHandoffState === 'function' && winInput.isUsingNativeHelper?.()) {
      const oh = getOverlayHwndDecimal();
      winInput.getFocusHandoffState(oh, 250).then((hw) => {
        diagLog?.record('focus', event, hw ? { ...base, fgHwnd: hw.foregroundHwnd, fgPid: hw.foregroundPid, wsExNoActivate: hw.wsExNoActivate } : base);
      }).catch(() => {
        diagLog?.record('focus', event, base);
      });
    } else {
      diagLog.record('focus', event, base);
    }
  } catch {
    // diagnostics never interrupt overlay focus handoff
  }
}

function hideOverlayCompletely() {
  overlayOpenGen += 1;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    const wasVisible = mainWindow.isVisible();
    mainWindow.setIgnoreMouseEvents(true, { forward: true });
    mainWindow.setFocusable(false);
    mainWindow.setAlwaysOnTop(false);
    if (wasVisible) mainWindow.hide();
    if (wasVisible) recordFocusBreadcrumb('focus:overlay-hide');
  } catch {
    // ignore
  }
}
let tray = null;
let localServer = null;
let craftMarketAccess = null;
let tradeAdviserService = null;
let craftOptimizer = null;
let localApiUrl = 'http://127.0.0.1:4829';
const localApiToken = crypto.randomBytes(24).toString('hex');
let focusPollTimer = null;
let modalOrEditInteractive = false;
let lastPoe2Focused = false;
let lastPoe2Running = null;
let lastRunningCheckAt = 0;
let returnFocusToPoe2OnClose = false;
let trayOpenedOutsideGame = false;
let gameBehindTray = false;
let contextMenuOpen = false;
let overlayPausedGame = false; // for the open window: true, false, or 'maybe' once the pause key was sent or the game was in front again
let isGameInAnotherLanguage = false; // as far as the log or a copied item has shown
let isFlushingFrame = false;
let lastHoverAllowClick = false;
let suppressBlurCloseUntil = 0;
let focusCheckGen = 0;
let foregroundTransitionGen = 0;
let overlayBlurGen = 0;
let overlayFocusGen = 0;
let observedForegroundTitle = null;
let gameReturnOnRefocus = false;
let tradeReturnedToGame = false;
let dialogOpen = false;
let externalTradeHandoff = false;
let externalTradeSawOtherApp = false;
let externalSnipActive = false;
const launchedInAutostart = process.argv.includes('--autostart');

const winInput = new WindowsInputBridge();
const tradeBrowser = new TradeBrowserManager({ winInput, BrowserWindow, shell: { openExternal: openExternalWithOverlayYield } });
let pobBridge = null;
let logWatcher = null;
let guideRecovery = null;
let latestCharacterUpdate = null; // sent again whenever the renderer (re)loads
let zonesOfLatestCharacter = []; // where it was in this login before the log had named it, and since
let otherPlayersOfLogin = new Set(); // lower-case names the log showed that are not the player's
let diagLog = null;
let acceptedServicesStarted = false;
let releaseStatus = '';
const releaseInstaller = createReleaseInstaller({
  currentVersion: () => app.getVersion(),
  canUseSettings: () => acceptedServicesStarted && !shutdownInProgress,
  dialog,
  portable: () => require('./tray-revert').isPortableInstall({ env: process.env, packaged: app.isPackaged,
    execPath: process.execPath, existsSync: fs.existsSync }),
  setStatus: text => { releaseStatus = text; updateTrayStatusMenu(); },
  makeTemp: () => fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-public-installer-')),
  openBrowser: page => openExternalWithOverlayYield(page),
  openInstaller: closeAndOpenReleaseInstaller,
});
function revertTrayItem() {
  return { label: 'Revert to Previous Version...', click: () => releaseInstaller.revertFromTray() };
}
let acceptedServicesStart = null;
let legalWelcomeActive = false;
let legalAcceptedThisLaunch = false;

const configFile = createSettingsFile(() => path.join(app.getPath('userData'), 'overlay-config.json'));
const settingsWarningsGiven = new Set(); // their titles
let unseenToasts = []; // see tellWhenVisible

function getDefaultClientConfig() {
  return {
    configSchemaVersion: 1,
    buildCard: '',
    autoCharacter: null,
    characterBefore: null, // the one on screen before this login, in case the log names another player first
    creditsBefore: null, // the progress the named character had before this login, for the same case
    creditsTaken: {}, // what was taken back, per name, in case that was the mistake
    characterProgress: {},
    characterLevels: {}, // the last level the log showed, and when, per name
    archivedProgress: [], // of earlier characters whose names are in use again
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
    askAiUsePob: false,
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
      craftCapture: 'F3',
      drawer: 'Alt+H',
      connectedZones: 'Alt+C',
      toggleZoneMinimize: 'Alt+Z',
      editHud: 'Alt+L',
    },
    askHotkeysCustomized: {}, // which of the three Ask keys the player chose
    movesWithWasd: false, // what the player was last told about
    quickChatHotkeys: [
      { key: 'F5', command: '/hideout' },
      { key: 'F6', command: '/deaths' },
      { key: 'F7', command: '/remaining' },
      { key: 'F8', command: '' },
    ],
    zoneGuideOptions: {
      enabled: true,
      autoMinimizeInTown: true,
      townMinimized: true,
      zoneMinimized: false,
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
          '(ignited|burning) g',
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

/** The game calls it "Ignited Ground"; the filter that comes with the app used to look for "Burning Ground" only. */
function updateDefaultDangerFilter(filter) {
  if (filter?.id !== 'default-safe' || !Array.isArray(filter.rules)) return filter;
  return { ...filter, rules: filter.rules.map((rule) => (rule === 'burning g' ? '(ignited|burning) g' : rule)) };
}

/** What the file holds, with everything it lacks filled in. */
function completeClientConfig(saved) {
  const defaults = getDefaultClientConfig();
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
      const savedZ = saved.zoneGuideOptions || {};
      const z = { ...defaults.zoneGuideOptions, ...savedZ };
      if (!saved.zoneGuideOptions || saved.zoneGuideOptions.leftWallMigrated !== true) {
        z.autoMinimizeInTown = true;
        z.leftWallMigrated = true;
      }
      if (savedZ.townMinimized === undefined) {
        z.townMinimized = z.autoMinimizeInTown !== false;
      } else {
        z.townMinimized = Boolean(savedZ.townMinimized);
      }
      if (savedZ.zoneMinimized === undefined) {
        z.zoneMinimized = false;
      } else {
        z.zoneMinimized = Boolean(savedZ.zoneMinimized);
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
      ? saved.dangerFilters.map(updateDefaultDangerFilter)
      : defaults.dangerFilters,
    characterProgress: { ...(saved.characterProgress || {}) },
    verisiumProgress: mergeVerisiumMaps(saved.verisiumProgress),
    ...(saved.verisiumProgress?.v_a4_vault && saved.autoCharacter?.name && !saved.legacyVaultOwner
      ? { legacyVaultOwner: getVerisiumScopeKey('', saved.autoCharacter.name).split('|').pop() } : {}),
    verisiumProgressByScope: Object.fromEntries(Object.entries(saved.verisiumProgressByScope || {})
      .map(([key, records]) => [key, mergeVerisiumMaps(records)])),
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
    if (!saved.tradeBrowser || saved.tradeBrowser === 'auto-popup') merged.tradeBrowser = 'system';
  }
  merged.slimMode = merged.slimMode === true;
  merged.askAiUsePob = !merged.slimMode && merged.askAiUsePob === true;
  if (merged.slimMode) merged.pobLabAutoMode = 'manual';
  return merged;
}

function readClientConfig() {
  const { status, data } = configFile.read();
  const isUnread = status === 'held' && !data;
  const config = data ? completeClientConfig(data) : getDefaultClientConfig();
  if (data && data.tradeBrowserDefaultMigrated !== true) configFile.write(config);
  if (status === 'damaged' && !data) {
    warnAboutSettings('Settings Were Reset', 'The settings file of PoE2 Companion was damaged, so it starts with fresh settings. The damaged file was kept next to it as overlay-config.damaged.json.');
  }
  return { config, isUnread };
}

function loadClientConfig() {
  return readClientConfig().config;
}

function warnAboutSettings(title, detail) {
  if (settingsWarningsGiven.has(title)) return;
  settingsWarningsGiven.add(title);
  diagLog?.record('main', 'config:problem', { title });
  tellWhenVisible({ title, detail });
}

const canPlayerSeeOverlay = () => rendererReady && Boolean(mainWindow) && !mainWindow.isDestroyed() && mainWindow.isVisible();

/** For what the app finds out at its start or in the background. A message is gone after a few seconds, so it waits for the overlay. */
function tellWhenVisible(toast) {
  unseenToasts.push(toast);
  showUnseenToasts();
}

function showUnseenToasts() {
  if (!canPlayerSeeOverlay()) return;
  for (const toast of unseenToasts.splice(0)) sendToRenderer('overlay:toast', toast);
}

function saveClientConfig(patch) {
  const { config: current, isUnread } = readClientConfig();
  const next = applyConfigPatch(current, patch);
  // Saved settings that nobody has been able to read yet are never replaced.
  if (!isUnread) configFile.write(next);
  if (focusPollTimer && current.slimMode !== next.slimMode) armFocusPoll(next);
  return next;
}

function applyConfigPatch(current, patch) {
  const next = {
    ...current,
    ...patch,
    ...(patch.autoStartWithPoe2 !== undefined && Boolean(patch.autoStartWithPoe2) !== Boolean(current.autoStartWithPoe2)
      ? { autoStartPending: true } : {}),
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
  next.askAiUsePob = !next.slimMode && next.askAiUsePob === true;
  if (next.slimMode) next.pobLabAutoMode = 'manual';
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
  const calculate = (run, { isAboutCharacter = () => true } = {}) => async (payload = {}) => {
    let xml = String(payload?.rawXml || '').trim();
    let characterName = String(payload?.characterName || '').trim();
    if (!xml) {
      const { name, error } = findCharacter(characterName);
      if (error && isAboutCharacter(payload || {})) return { ok: false, error };
      const build = pobBridge?.loadSavedBuild(name || loadClientConfig()?.autoCharacter?.name);
      xml = build?.rawXml || '';
      characterName = build?.characterName || name;
    }
    if (!xml) return { ok: false, error: 'No saved PoB2 build XML found yet. Ask the player to import their character from Path of Building 2 first.' };
    // What the player set in the Build tab counts, unless the agent asks for something else.
    const { sliderMode, focusTick, waystoneTier, farmingGoal } = pobBridge?.loadCharacterMemory(characterName)?.playstyle || {};
    const settings = characterName ? { waystoneTier, farmingGoal, focusTick: sliderMode === 'manual' ? focusTick : undefined } : {};
    const result = await run(xml, { ...settings, ...payload, characterName });
    return characterName ? { ...result, characterName } : result;
  };

  return {
    getAvailability: () => pobEngine.getAvailability(),
    listCoachSavedBuilds: () => pobBridge?.listCoachSavedBuilds?.() || [],
    readCoachSavedBuild: canonicalLabel => pobBridge?.readCoachSavedBuild?.(canonicalLabel) || null,
    askSnapshot: input => require('./ask-pob').askSnapshot(input, {
      getConfig: loadClientConfig, loadBuild: name => pobBridge?.peekSavedBuild(name), engine: pobEngine,
      getBuildSettings: (name, cfg) => {
        const playstyle = pobBridge?.loadCharacterMemory(name)?.playstyle;
        const current = cfg.autoCharacter;
        const ownsLiveLevel = String(current?.name || '').trim().toLowerCase() === name.toLowerCase();
        const furthest = ownsLiveLevel ? current.furthestAct : '';
        const visited = cfg.characterProgress?.[name.toLowerCase()]?.visitedZones || [];
        const campaignAct = furthest === 'Endgame' || visited.includes('The Ziggurat Refuge') ? 7 : Number(String(furthest).match(/^Act ([1-6])$/i)?.[1]);
        return { waystoneTier: playstyle?.waystoneTier, farmingGoal: playstyle?.farmingGoal, campaignAct,
          liveCharLevel: ownsLiveLevel ? Number(current.level) : undefined };
      },
    }),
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
    // Gems and uniques are the same for everybody. A build only has to be open to look them up. A passive comes with
    // whether this character has it and how far away it is.
    queryPobData: calculate((xml, payload) => pobEngine.queryPobData(xml, payload), {
      isAboutCharacter: ({ queryType }) => ['stats', 'skills', 'nodes'].includes(normalizeQueryType(queryType || 'stats')),
    }),
  };
}

// Another program can use the first port, and Windows can keep whole ranges of ports for Hyper-V, WSL or Docker. Always
// the same replacements in the same order, because the player's AI agents keep the address. 0 is any free port.
const LOCAL_API_PORTS = [4829, 14829, 24829, 34829, 0];

async function startEmbeddedLocalApi() {
  const dataDir = path.join(app.getPath('userData'), 'data');
  const kbDir = path.join(__dirname, '..', 'kb');
  const { server, agentInbox, currentLeague, trade } = createLocalHubServer({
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
    for (const port of LOCAL_API_PORTS) {
      try {
        await listen(port);
        break;
      } catch (error) {
        if (!['EADDRINUSE', 'EACCES'].includes(error.code) || port === LOCAL_API_PORTS.at(-1)) throw error;
      }
    }
    localApiUrl = `http://127.0.0.1:${server.address().port}`;
    agentInbox.configure({ apiBaseUrl: localApiUrl });
    craftMarketAccess = { league:currentLeague, blocked:()=>!(server.listening && typeof trade?.isBrowserOnly==='function') ||
      trade.tradeBrowserOnlyMode===true || trade.isBrowserOnly()===true };
    return currentLeague;
  } catch (error) {
    try { server.close(); } catch { /* ignore */ }
    localServer = null;
    throw error;
  }
}

const { normalizeRawPoeItemText, isLikelyPoeItem, looksLikeNonEnglishItem } = require('../hub/item-parser');

async function captureItemFromCursor(mode = 'price', expectedIdentity = null, triggerKey = '') {
  const identity = expectedIdentity || await winInput.getForegroundPoe2Identity();
  if (!identity) return { text: '', status: 'not-focused' };
  const res = await winInput.copyHoveredItem(mode, identity, triggerKey);
  const clipboardRestoreFailed = Boolean(res?.clipboardRestoreFailed);
  const normalized = normalizeRawPoeItemText(res?.ok ? res.text : '');
  if (normalized && isLikelyPoeItem(normalized)) {
    isGameInAnotherLanguage = false;
    return { text: normalized, status: clipboardRestoreFailed ? 'copied-clipboard-restore-failed' : 'ok', ...(clipboardRestoreFailed ? { clipboardRestoreFailed: true } : {}) };
  }
  if (res?.ok && looksLikeNonEnglishItem(res.text)) {
    isGameInAnotherLanguage = true;
    return { text: '', status: 'non-english-client', ...(clipboardRestoreFailed ? { clipboardRestoreFailed: true } : {}) };
  }
  return { text: '', status: res?.status || 'empty', ...(clipboardRestoreFailed ? { clipboardRestoreFailed: true } : {}) };
}

async function captureGameFrame(expectedIdentity = null) {
  try {
    const identity = expectedIdentity || await winInput.getForegroundPoe2Identity();
    if (!identity) return { ok: false, code: 'NOT_POE2_FOREGROUND' };
    const menuVersion = await winInput.menuVersion(detectInventoryKey());
    const capturedAt = Date.now();
    const frame = await winInput.captureForegroundPoe2Frame(identity);
    return frame?.ok && frame.dataUrl ? { ...frame, identity, menuVersion, capturedAt } : { ok: false, code: frame?.code || 'CAPTURE_UNAVAILABLE' };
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
    const question = {
      type: 'info',
      title: 'Screenshot privacy',
      message: 'Allow screenshots of the game?',
      detail: 'Screenshot hotkeys capture a single image of the focused Path of Exile 2 window. The manual Snip tool captures the region you select. Review your preview: if you send an image with a question, your selected AI provider receives it. Only share content you have permission to send.\n\nAuto-Pause needs a picture too: when you open PoE2 Companion with a hotkey outside of town, it takes one picture of the game to see whether it is already paused (in town too if you let it pause there). That picture is read on this PC only, is never sent anywhere, and is deleted at once. You can turn Auto-Pause off in Settings.',
      buttons: ['Continue', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    };
    // An open window of the app lies above everything, so the question has to belong to it to be seen. Without one the
    // question must not, or Windows would not go back to the game after it.
    const owner = modalOrEditInteractive && mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() ? [mainWindow] : [];
    const choice = await dialog.showMessageBox(...owner, question);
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

function buildSpellcheckMenuTemplate(contents, params) {
  const items = [];
  if (params.isEditable && params.misspelledWord) {
    for (const word of params.dictionarySuggestions || []) {
      items.push({ label: word, click: () => contents.replaceMisspelling(word) });
    }
    if (items.length) items.push({ type: 'separator' });
  }
  if (params.isEditable && params.selectionText) items.push({ role: 'cut' });
  if (params.selectionText) items.push({ role: 'copy' });
  if (params.isEditable) items.push({ role: 'paste' }, { role: 'selectAll' });
  return items;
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

const isOverlayTitle = (title) => OVERLAY_TITLE_RE.test(String(title || '').trim());

const { canCloseToGame } = require('./modal-focus-policy');
let externalAppBackgrounded = false;
let externalLaunchAt = 0;
let overlayLowered = false; // the open panel gave up its place above all other windows
let overlayInputYielded = false; // it also lets clicks through
let lowerOverlayGen = 0;

function modalFocusAuxiliaryBusy() {
  return snipInProgress || dialogOpen || contextMenuOpen || externalTradeHandoff
    || tradeBrowser.isTradeWindowFocused();
}
function suspendOverlayEscape() {
  // This edition handles Escape only in its focused renderer.
}
function yieldOverlayInput(win, { keepTopmost = false } = {}) {
  if (!win || win.isDestroyed() || overlayInputYielded) return;
  overlayInputYielded = true;
  if (!keepTopmost && !overlayLowered) {
    overlayLowered = true;
    win.setAlwaysOnTop(false);
  }
  // Losing topmost alone can leave this window over ordinary windows on
  // Windows. Keep the visible reference, but never intercept their clicks.
  win.setIgnoreMouseEvents(true, { forward: true });
}

/**
 * Puts the open panel right behind the app in front (or behind the window under a clicked backdrop point):
 * that app gets its own clicks, and the panel stays visible and clickable beside it. Only a helper that
 * cannot place the panel behind another app falls back to click-through, and never while focused and active.
 */
async function lowerOverlayForOtherApp(win, point = null, { keepLoweredIfFocused = false } = {}) {
  if (!win || win.isDestroyed() || externalSnipActive) return;
  const reqGen = ++lowerOverlayGen;
  if (!overlayLowered) {
    overlayLowered = true;
    win.setAlwaysOnTop(false);
  }
  let lowered = false;
  try { lowered = await winInput.lowerOverlayBehindForeground(win, point) === true; } catch { /* no helper */ }
  if (mainWindow !== win || win.isDestroyed()) return;
  if (!overlayLowered) {
    // The player came back (or started external snipping) in the meantime, and the late answer took topmost away again.
    if (win.isVisible() && (!externalAppBackgrounded || externalSnipActive)) win.setAlwaysOnTop(true, 'screen-saver');
    return;
  }
  if (reqGen !== lowerOverlayGen || externalSnipActive) return;
  if (!modalOrEditInteractive) return;
  if (!lowered) {
    // Never leave an actively focused panel stuck click-through after a failed lowering call.
    if (win.isFocused()) {
      overlayInputYielded = false;
      win.setIgnoreMouseEvents(false);
      if (!keepLoweredIfFocused && !externalAppBackgrounded) {
        overlayLowered = false;
        win.setAlwaysOnTop(true, 'screen-saver');
      }
      return;
    }
    // Never leave the panel stuck click-through over the Windows desktop (shell),
    // where native LOWER_OVERLAY_BEHIND_FG intentionally returns behindFg:false.
    const fgOwner = typeof winInput?.getForegroundOwner === 'function'
      ? await winInput.getForegroundOwner().catch(() => '')
      : '';
    if (mainWindow !== win || win.isDestroyed() || reqGen !== lowerOverlayGen || externalSnipActive || !modalOrEditInteractive) return;
    if (fgOwner === 'shell') {
      overlayInputYielded = false;
      win.setIgnoreMouseEvents(false);
      return;
    }
    yieldOverlayInput(win);
  } else if (overlayInputYielded && !externalSnipActive) {
    overlayInputYielded = false;
    win.setIgnoreMouseEvents(false);
  }
}

async function openExternalWithOverlayYield(url) {
  const win = mainWindow;
  const session = focusCheckGen;
  const blur = overlayBlurGen;
  const heldInput = modalOrEditInteractive && win && !win.isDestroyed() &&
    win.isFocused() && !externalAppBackgrounded;
  if (modalOrEditInteractive && !externalSnipActive && !snipInProgress && win && !win.isDestroyed()) {
    externalLaunchAt = Date.now();
    keepModalForOtherApp();
  }
  try {
    const opened = await shell.openExternal(url);
    // Windows accepts a link before the browser is in front, so look again a moment later.
    const isWaiting = () => win && mainWindow === win && !win.isDestroyed() && session === focusCheckGen &&
      modalOrEditInteractive && externalAppBackgrounded;
    if (isWaiting()) {
      void lowerOverlayForOtherApp(win);
      setTimeout(() => { if (isWaiting() && !win.isFocused()) void lowerOverlayForOtherApp(win); }, 180);
    }
    return opened;
  } catch (error) {
    // A launch failure may restore input only to the unchanged, still
    // focused panel; never get keyboard focus back from the destination app.
    if (heldInput && mainWindow === win && session === focusCheckGen &&
        blur === overlayBlurGen && !win.isDestroyed() && win.isFocused()) restoreFocusedModal(true);
    throw error;
  }
}

function keepModalForOtherApp(snipper = false, point = null, opts = {}) {
  if (!mainWindow || mainWindow.isDestroyed() || (!modalOrEditInteractive && (!snipper || !mainWindow.isVisible()))) return;
  if (!snipper && (externalSnipActive || snipInProgress)) return;
  returnFocusToPoe2OnClose = false;
  externalSnipActive = snipper;
  suspendOverlayEscape();
  if (!snipper) gameReturnOnRefocus = false;
  if (modalOrEditInteractive) {
    externalAppBackgrounded = true;
    if (!mainWindow.isVisible()) mainWindow.showInactive();
    if (snipper) {
      lowerOverlayGen += 1;
      if (overlayLowered) {
        overlayLowered = false;
        mainWindow.setAlwaysOnTop(true, 'screen-saver');
      }
      yieldOverlayInput(mainWindow, { keepTopmost: true });
    } else {
      void lowerOverlayForOtherApp(mainWindow, point, opts);
    }
  } else if (snipper) {
    externalAppBackgrounded = true;
    if (overlayLowered) {
      overlayLowered = false;
      mainWindow.setAlwaysOnTop(true, 'screen-saver');
    }
  } else if (!externalAppBackgrounded) {
    externalAppBackgrounded = true;
    overlayLowered = true;
    mainWindow.setAlwaysOnTop(false);
  }
}
/** Back in the game from another app: the panel that stayed open goes above the game again, not behind it. */
function raisePanelAboveGame() {
  lowerOverlayGen += 1;
  externalTradeHandoff = false;
  externalTradeSawOtherApp = false;
  overlayLowered = false;
  overlayInputYielded = false;
  externalAppBackgrounded = false;
  externalSnipActive = false;
  tradeReturnedToGame = true;
  gameReturnOnRefocus = true;
  returnFocusToPoe2OnClose = true;
  mainWindow.setAlwaysOnTop(true, 'screen-saver');
  mainWindow.setIgnoreMouseEvents(false);
  if (!mainWindow.isVisible()) mainWindow.showInactive();
}
function restorePassiveHudAfterSnip() {
  if (modalOrEditInteractive || !externalSnipActive) return;
  externalSnipActive = false;
  externalAppBackgrounded = false;
  if (mainWindow.isVisible()) mainWindow.setAlwaysOnTop(true, 'screen-saver');
}
function restoreFocusedModal(focusEvent = false) {
  if (!modalOrEditInteractive || !mainWindow || mainWindow.isDestroyed()) return;
  // If an external link or Trade launch never moved Windows focus away from our focused panel,
  // clear the stale backgrounded state once the launch grace window expires.
  const launchTimeoutMs = externalTradeHandoff ? 2500 : 1200;
  const staleExternalLaunch = !focusEvent && mainWindow.isFocused() && externalAppBackgrounded &&
    (!externalTradeHandoff || !externalTradeSawOtherApp) && !externalSnipActive &&
    typeof externalLaunchAt === 'number' && externalLaunchAt > 0 && Date.now() - externalLaunchAt >= launchTimeoutMs;
  // A poll can still find the old foreground while a shell launch is
  // pending. Re-enable input on a genuine return, not on that stale sample;
  // however, if the overlay is actively focused and no longer backgrounded, clear stale click-through.
  if ((externalAppBackgrounded || externalTradeHandoff || externalSnipActive) && !focusEvent && !staleExternalLaunch) return;
  if (overlayInputYielded && !focusEvent && !mainWindow.isFocused()) return;
  if (focusEvent) {
    lowerOverlayGen += 1;
    if (typeof overlayFocusGen === 'number') overlayFocusGen += 1;
  } else if (staleExternalLaunch) {
    lowerOverlayGen += 1;
  }
  externalLaunchAt = 0;
  tradeReturnedToGame = false;
  const hadYieldedInput = overlayInputYielded;
  overlayInputYielded = false;
  const wasLowered = (focusEvent || staleExternalLaunch) && overlayLowered;
  if (focusEvent || staleExternalLaunch) overlayLowered = false;
  if (externalTradeHandoff || externalAppBackgrounded || hadYieldedInput) {
    externalTradeHandoff = false;
    externalTradeSawOtherApp = false;
    mainWindow.setIgnoreMouseEvents(false);
  }
  if (gameReturnOnRefocus) returnFocusToPoe2OnClose = true;
  if (externalAppBackgrounded || externalSnipActive || hadYieldedInput || wasLowered) {
    externalAppBackgrounded = false;
    externalSnipActive = false;
    mainWindow.setAlwaysOnTop(true, 'screen-saver');
  }
  hasOverlayBeenInFront = true;
}
function closeWhenGameAlreadyFocused(generation, verifiedGame) {
  if (generation !== focusCheckGen || backdropPending || externalAppBackgrounded || tradeReturnedToGame || !mainWindow || mainWindow.isDestroyed() ||
      !canCloseToGame({ active: modalOrEditInteractive, auxiliary: modalFocusAuxiliaryBusy(),
        insideGrace: Date.now() < suppressBlurCloseUntil, overlayFocused: mainWindow.isFocused(),
        observedOverlayFocus: hasOverlayBeenInFront, verifiedGame })) return false;
  returnFocusToPoe2OnClose = false;
  lastPoe2Focused = true;
  sendToRenderer('overlay:force-close-modal', { mainHandled: true, returnedToPoe2: true });
  setOverlayInteractive(false, false, true);
  return true;
}

let backdropPending = false;
let externalAppSeenGen = 0;
let osFgEventGen = 0;
async function dismissOverlayBackdrop(clickPoint = null) {
  const win = mainWindow;
  if (backdropPending || externalAppBackgrounded || overlayInputYielded || !modalOrEditInteractive || !win ||
      win.isDestroyed() || !win.isFocused() || modalFocusAuxiliaryBusy()) return { ok: false };
  const session = focusCheckGen;
  const startBlur = overlayBlurGen;
  const startFocus = typeof overlayFocusGen === 'number' ? overlayFocusGen : 0;
  const startFgGen = typeof foregroundTransitionGen === 'number' ? foregroundTransitionGen : 0;
  const startExtGen = typeof externalAppSeenGen === 'number' ? externalAppSeenGen : 0;
  // Not the blur count alone: handing over to the game blurs the panel away (win.isFocused() === false),
  // whereas any intervening refocus (overlayFocusGen) or blur+refocus invalidates a pending backdrop check.
  const currentSession = () => mainWindow === win && !win.isDestroyed() && session === focusCheckGen &&
    modalOrEditInteractive && !externalAppBackgrounded && !externalSnipActive && !modalFocusAuxiliaryBusy() &&
    (typeof overlayFocusGen !== 'number' || overlayFocusGen === startFocus) &&
    !(overlayBlurGen !== startBlur && win.isFocused());
  const rawCursor = clickPoint && typeof clickPoint === 'object' &&
    Number.isFinite(Number(clickPoint.x)) && Number.isFinite(Number(clickPoint.y))
    ? { x: Math.round(Number(clickPoint.x)), y: Math.round(Number(clickPoint.y)) }
    : screen.getCursorScreenPoint();
  const point = typeof screen.dipToScreenPoint === 'function' ? screen.dipToScreenPoint(rawCursor) : rawCursor;
  const stepBack = async () => {
    if (!currentSession()) return;
    if (overlayBlurGen !== startBlur && win.isFocused()) return;
    const title = typeof winInput?.getActiveWindowTitle === 'function'
      ? String(await winInput.getActiveWindowTitle().catch(() => '')).trim()
      : '';
    if (!currentSession()) return;
    if (overlayBlurGen !== startBlur && win.isFocused()) return;
    const snipper = typeof isExternalSnipToolFocused === 'function'
      ? await isExternalSnipToolFocused(title, { allowProcessProbe: true })
      : false;
    if (!currentSession()) return;
    if (overlayBlurGen !== startBlur && win.isFocused()) return;
    if (snipper) {
      keepModalForOtherApp(true);
      return;
    }
    const stillFocused = win.isFocused();
    keepModalForOtherApp(false, point, { keepLoweredIfFocused: stillFocused });
    // A panel that is still in front itself must judge its next backdrop click again.
    if (stillFocused) externalAppBackgrounded = false;
  };
  backdropPending = true;
  let keepPointTarget = false;
  try {
    // The game's rectangle is not evidence that the game is what the player
    // sees there. Only the window order tells whether the click meant it.
    const underPoe2 = await winInput.isPoe2DirectlyUnderPoint(point, process.pid);
    if (!currentSession()) return { ok: false };
    if (underPoe2 === 'elevated') {
      const expectedElevHwnd = Number.isSafeInteger(winInput?._lastPointPoe2Hwnd) && winInput._lastPointPoe2Hwnd > 0
        ? winInput._lastPointPoe2Hwnd
        : 0;
      const expectedElevPid = Number.isSafeInteger(winInput?._lastPointPoe2Pid) && winInput._lastPointPoe2Pid > 0
        ? winInput._lastPointPoe2Pid
        : 0;
      const title = typeof winInput?.getActiveWindowTitle === 'function'
        ? String(await winInput.getActiveWindowTitle().catch(() => '')).trim()
        : '';
      if (!currentSession()) return { ok: false };
      const snipper = typeof isExternalSnipToolFocused === 'function'
        ? await isExternalSnipToolFocused(title, { allowProcessProbe: true })
        : false;
      if (!currentSession()) return { ok: false };
      if (snipper) {
        keepModalForOtherApp(true);
        return { ok: false };
      }
      const fgBeforeCheck = typeof foregroundTransitionGen === 'number' ? foregroundTransitionGen : 0;
      const liveOwner = typeof winInput?.getForegroundOwner === 'function'
        ? String(await winInput.getForegroundOwner().catch(() => '') || '').trim()
        : '';
      const liveTitle = typeof winInput?.getActiveWindowTitle === 'function'
        ? String(await winInput.getActiveWindowTitle().catch(() => '')).trim()
        : title;
      const ownerRecheck = typeof winInput?.getForegroundOwner === 'function'
        ? String(await winInput.getForegroundOwner().catch(() => '') || '').trim()
        : liveOwner;
      const liveGameId = expectedElevHwnd > 0 && typeof winInput?.getForegroundPoe2Identity === 'function'
        ? await winInput.getForegroundPoe2Identity().catch(() => null)
        : null;
      if (!currentSession()) return { ok: false };
      const fgChangedDuringCheck = typeof foregroundTransitionGen === 'number' && foregroundTransitionGen !== fgBeforeCheck;
      const stillOwnClick = win.isFocused() && overlayBlurGen === startBlur &&
        (typeof overlayFocusGen !== 'number' || overlayFocusGen === startFocus) &&
        (typeof foregroundTransitionGen !== 'number' || foregroundTransitionGen === startFgGen) &&
        !(typeof externalAppSeenGen === 'number' && externalAppSeenGen !== startExtGen);
      const wrongPoe2Client = (expectedElevHwnd > 0 && Boolean(liveGameId) && Number(String(liveGameId).split(':')[0]) !== expectedElevHwnd) ||
        (expectedElevPid > 0 && ownerRecheck !== String(process.pid) && (
          (/^\d+$/.test(ownerRecheck) && Number(ownerRecheck) !== expectedElevPid) ||
          (ownerRecheck === 'game' && !liveGameId)
        ));
      const liveIsPoe2 = !fgChangedDuringCheck && !wrongPoe2Client && ownerRecheck === liveOwner &&
        typeof isPoe2GameTitle === 'function' && isPoe2GameTitle(liveTitle);
      const liveIsOwn = ownerRecheck === String(process.pid);
      const liveOtherApp = !liveIsPoe2 && (
        Boolean(ownerRecheck && ownerRecheck !== 'game' && ownerRecheck !== 'shell' && !liveIsOwn) ||
        (!ownerRecheck && Boolean(liveTitle) && !isTransientWindowsShellTitle(liveTitle))
      );
      if (fgChangedDuringCheck || wrongPoe2Client || liveOtherApp || (!stillOwnClick && !liveIsPoe2)) {
        if (!win.isFocused() || liveOtherApp || fgChangedDuringCheck) await stepBack();
        return { ok: false };
      }
      // Non-elevated helper cannot SetForegroundWindow on an elevated game, so close cleanly like Esc/X.
      returnFocusToPoe2OnClose = false;
      sendToRenderer('overlay:force-close-modal', { mainHandled: true, backdrop: true });
      setOverlayInteractive(false, false, false);
      return { ok: true };
    }
    if (underPoe2 === true) {
      // Hand over only while the panel still owns the unbroken foreground that initiated this click;
      // never call focusPoe2 (or retry from Windows shell) if the player already switched to another app.
      const startedFocusHandoff = win.isFocused() && overlayBlurGen === startBlur &&
        (typeof overlayFocusGen !== 'number' || overlayFocusGen === startFocus);
      const expectedPoe2Hwnd = Number.isSafeInteger(winInput?._lastPointPoe2Hwnd) && winInput._lastPointPoe2Hwnd > 0
        ? winInput._lastPointPoe2Hwnd
        : 0;
      let otherClientInFront = false;
      let hideAndRetry = false;
      const verifyGameInFront = async () => {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          if (!currentSession()) return false;
          const fgBefore = typeof foregroundTransitionGen === 'number' ? foregroundTransitionGen : 0;
          const extBefore = typeof externalAppSeenGen === 'number' ? externalAppSeenGen : 0;
          const id = await winInput.getForegroundPoe2Identity();
          if (!currentSession() || !id) return false;
          if (expectedPoe2Hwnd > 0 && Number(String(id).split(':')[0]) !== expectedPoe2Hwnd) {
            otherClientInFront = true;
            return false;
          }
          const fgNow = typeof foregroundTransitionGen === 'number' ? foregroundTransitionGen : 0;
          const extNow = typeof externalAppSeenGen === 'number' ? externalAppSeenGen : 0;
          if (extNow !== extBefore) return false;
          if (fgNow === fgBefore) return true;
        }
        return false;
      };
      if (startedFocusHandoff) await winInput.focusPoe2(session);
      const postFocusFgGen = typeof foregroundTransitionGen === 'number' ? foregroundTransitionGen : 0;
      const postFocusOsFgGen = typeof osFgEventGen === 'number' ? osFgEventGen : 0;
      const handoffRejected = startedFocusHandoff &&
        (winInput?._lastFocusResult === 'stale' || winInput?._lastFocusResult === 'not-found');
      let inGame = await verifyGameInFront();
      if (!inGame && startedFocusHandoff && !handoffRejected && currentSession()) {
        const frontBeforeWait = typeof winInput?.getForegroundOwner === 'function'
          ? await winInput.getForegroundOwner()
          : '';
        const otherAppInFront = Boolean(frontBeforeWait) &&
          frontBeforeWait !== 'shell' && frontBeforeWait !== 'game' && frontBeforeWait !== String(process.pid);
        // Windows can briefly pick its desktop or taskbar in between. Correct that once, and nothing else.
        await new Promise((resolve) => setTimeout(resolve, 60));
        const frontAfterWait = !otherAppInFront ? await winInput.getForegroundOwner() : '';
        const fgDelta = () => typeof osFgEventGen === 'number'
          ? osFgEventGen - postFocusOsFgGen
          : (typeof foregroundTransitionGen === 'number' ? foregroundTransitionGen - postFocusFgGen : 0);
        const extAppSeen = () => typeof externalAppSeenGen === 'number' && externalAppSeenGen !== startExtGen;
        const shellInFront = !otherAppInFront && !extAppSeen() && fgDelta() < 2 && frontAfterWait === 'shell';
        if (shellInFront && currentSession()) await winInput.focusPoe2(session);
        inGame = await verifyGameInFront();
        if (!inGame && !otherAppInFront && !otherClientInFront && !['stale', 'not-found'].includes(winInput?._lastFocusResult)) {
          const lastOwner = await winInput.getForegroundOwner();
          hideAndRetry = !extAppSeen() && fgDelta() < 2 && (lastOwner === 'shell' || lastOwner === String(process.pid));
        }
      }
      if (inGame && currentSession()) {
        lastPoe2Focused = true;
        returnFocusToPoe2OnClose = false;
        sendToRenderer('overlay:force-close-modal', { mainHandled: true, backdrop: true });
        setOverlayInteractive(false, false, true);
        return { ok: true };
      }
      if (hideAndRetry && currentSession()) {
        // The click meant the game and nobody else is in front, but Windows does not let go of the visible panel.
        // Close it like Esc does: that hides the window first and then asks for the game once more.
        returnFocusToPoe2OnClose = true;
        trayOpenedOutsideGame = false;
        sendToRenderer('overlay:force-close-modal', { mainHandled: true, backdrop: true });
        // Only carry the still-current verified click, retaining its original age.
        const hwnd = winInput._lastPointPoe2Hwnd;
        const pid = winInput._lastPointPoe2Pid;
        const at = winInput._lastPointPoe2At;
        const age = Date.now() - at;
        const target = hwnd > 0 && hwnd === expectedPoe2Hwnd && Number.isSafeInteger(pid) && pid > 0 &&
          winInput._lastPointPoe2Session === session && age >= 0 && age < 15000 ? { hwnd, pid, at } : null;
        setOverlayInteractive(false, true);
        // The existing handoff awaits the foreground owner before using this session.
        if (target && focusCheckGen === session + 1 && !modalOrEditInteractive) {
          winInput._lastPointPoe2Hwnd = target.hwnd;
          winInput._lastPointPoe2Pid = target.pid;
          winInput._lastPointPoe2At = target.at;
          winInput._lastPointPoe2Session = focusCheckGen;
          keepPointTarget = true;
        }
        return { ok: true };
      }
      // The player went to another app in the meantime, or the game could not be asked at all.
      if (!win.isFocused()) await stepBack();
      return { ok: false };
    }
    await stepBack();
    return { ok: false };
  } catch {
    await stepBack();
    return { ok: false };
  } finally {
    backdropPending = false;
    if (!keepPointTarget) winInput?.clearPointPoe2Target?.();
  }
}

function isExternalSnipToolTitle(title) {
  const clean = String(title || '').trim();
  if (!clean) return false;
  if (/\s[-–—|]\s(?:google chrome|microsoft edge|mozilla firefox|brave|opera|vivaldi|arc|chromium|safari|notepad(?:\+\+)?|wordpad|visual studio code|cursor|sublime text|microsoft word|libreoffice(?:\s+\w+)?)\b/i.test(clean)) return false;
  if (/^\*?\s*[^-–—|]+\.(?:txt|md|json|js|ts|py|log|html|css|xml|csv|pdf|docx?|xlsx?|png|jpe?g|gif|webp|bmp)\b/i.test(clean)) return false;
  return /^(?:snipping tool(?:\s+overlay)?|screen snipping|screen clipping|snip & sketch|adobe express|sharex|greenshot|lightshot|gyazo|snagit)(?:$|\s+[-–—|]|\s+\()/i.test(clean);
}

function isTransientWindowsShellTitle(title) {
  const clean = String(title || '').trim();
  return /^(?:task switching|search|start|windows input experience|windows shell experience(?: host)?|notification center|quick settings|system tray overflow window\.?|program manager|shell_(?:secondary)?traywnd|progman|workerw|mstaskswwclass|notifyiconoverflowwindow)$/i.test(clean);
}

function isOtherExternalAppForeground(title, fgOwner = '') {
  const clean = String(title || '').trim();
  const owner = String(fgOwner || '').trim();
  if ((typeof isOverlayTitle === 'function' && isOverlayTitle(clean)) || isTransientWindowsShellTitle(clean) || owner === 'shell') return false;
  if (clean) return true;
  return Boolean(owner && owner !== 'unknown' && owner !== 'game' && owner !== String(process.pid));
}

async function isExternalSnipToolFocused(title, { allowProcessProbe = false } = {}) {
  if (isExternalSnipToolTitle(title)) return true;
  if (allowProcessProbe && !snipInProgress && winInput && typeof winInput.isSnipToolActive === 'function') {
    const active = await winInput.isSnipToolActive().catch(() => false);
    if (active) return true;
  }
  return false;
}

function setOverlayInteractive(interactive, dismissToGame = false, gameAlreadyFocused = false) {
  const nextInteractive = Boolean(interactive);
  if (legalWelcomeActive || !acceptedServicesStarted) return;
  if (nextInteractive && !rendererReady) {
    return;
  }
  const wasInteractive = modalOrEditInteractive;
  modalOrEditInteractive = nextInteractive;
  lowerOverlayGen += 1;
  overlayLowered = false;
  overlayInputYielded = false;
  lastHoverAllowClick = false;
  focusCheckGen += 1;
  const opGen = focusCheckGen;
  winInput.setInteractiveSession(opGen, nextInteractive);
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const cfg = loadClientConfig();
  if (nextInteractive) {
    if (!wasInteractive || lastPoe2Focused || returnFocusToPoe2OnClose) gameReturnOnRefocus = !trayOpenedOutsideGame &&
      Boolean(lastPoe2Focused || overlayPausedGame || returnFocusToPoe2OnClose);
    returnFocusToPoe2OnClose = gameReturnOnRefocus;
    if (!wasInteractive) hasOverlayBeenInFront = false;
    externalTradeHandoff = false;
    externalTradeSawOtherApp = false;
    externalSnipActive = false;
    externalAppBackgrounded = false;
    suppressBlurCloseUntil = Math.max(suppressBlurCloseUntil, Date.now() + 1500);
    mainWindow.setAlwaysOnTop(true, 'screen-saver');
    mainWindow.setFocusable(true);
    mainWindow.setIgnoreMouseEvents(false);
    mainWindow.show();
    mainWindow.focus();
    hasOverlayBeenInFront ||= mainWindow.isFocused?.() === true;
    recordFocusBreadcrumb('focus:overlay-show', {
      observedOverlayFocus: typeof mainWindow.isFocused === 'function' ? Boolean(mainWindow.isFocused()) : true,
    });
  } else {
    const wasExternalSnip = externalSnipActive || externalAppBackgrounded;
    externalAppBackgrounded = false;
    externalTradeHandoff = false;
    externalTradeSawOtherApp = false;
    externalSnipActive = false;
    if (wasExternalSnip) {
      try { mainWindow.setAlwaysOnTop(true, 'screen-saver'); } catch { /* ignore */ }
    }
    const shouldRefocusPoe2 = !trayOpenedOutsideGame && (returnFocusToPoe2OnClose ||
      (dismissToGame && gameReturnOnRefocus && mainWindow.isFocused()));
    gameReturnOnRefocus = false;
    trayOpenedOutsideGame = false;
    returnFocusToPoe2OnClose = false;
    overlayPausedGame = false;
    overlayOpenGen += 1;
    mainWindow.setIgnoreMouseEvents(true, { forward: true });
    if (shouldRefocusPoe2) {
      const current = () => opGen === focusCheckGen && !modalOrEditInteractive && mainWindow && !mainWindow.isDestroyed();
      const handoff = async () => {
        // The helper reports the owner PID even for untitled windows. Unknown
        // processes, including an Alt-Tab destination, must keep foreground.
        const owner = await winInput.getForegroundOwner();
        if (!current()) return false;
        if (owner === 'game') return true;
        if (owner !== 'shell' && owner !== String(process.pid)) return null;
        return winInput.focusPoe2(opGen);
      };
      // Hand over before giving up foreground privilege. Verify again after
      // hiding because Windows can briefly select the desktop during a blur.
      handoff().catch(() => null).then((first) => {
        if (!current()) return;
        if (mainWindow.isFocused()) mainWindow.blur();
        mainWindow.setFocusable(false);
        mainWindow.setAlwaysOnTop(false);
        const wasVisible = mainWindow.isVisible();
        if (wasVisible) {
          mainWindow.hide();
          recordFocusBreadcrumb('focus:overlay-hide');
        }
        setTimeout(async () => {
          if (!current()) return;
          const focused = first !== null && Boolean(await handoff().catch(() => false));
          if (!current()) return;
          lastPoe2Focused = focused;
          if (focused || cfg.onlyShowInPoe2 === false) {
            mainWindow.setAlwaysOnTop(true, 'screen-saver');
            mainWindow.showInactive();
          } else hideOverlayCompletely();
          recordFocusBreadcrumb('focus:return-to-game', { focusedPoe2: focused });
        }, 60);
      });
      return;
    }
    if (!gameAlreadyFocused && mainWindow.isFocused()) mainWindow.blur();
    mainWindow.setFocusable(false);
    if (cfg.onlyShowInPoe2 !== false && !lastPoe2Focused) {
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

function classifyPauseOcrResult(ocrResult, { pressesEscape = true, imageSize = null } = {}) {
  const ocrText = ocrResult === null ? null : (typeof ocrResult === 'string' ? ocrResult : (typeof ocrResult?.text === 'string' ? ocrResult.text : ''));
  if (ocrText === null || !String(ocrText).trim()) return 'unknown';
  const resolvedSize = imageSize || ocrResult?.imageSize || null;
  const opts = resolvedSize ? { imageSize: resolvedSize } : undefined;
  const pausedInfo = detectPoe2PausedFromOcrText(ocrResult, opts);
  if (pausedInfo.paused) return true;
  if (pausedInfo.uncertain) return 'unknown';
  return pressesEscape && findOpenGamePanel(ocrResult, opts) ? 'panel-open' : false;
}

/** true, false, 'panel-open' if Escape would only close an open game panel, or 'unknown'. */
async function isPoe2ScreenAlreadyPaused(capturedFrame, { pressesEscape = true } = {}) {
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

    const ocrResult = await winInput.ocrImageFile(tmpPath, 1050);
    const cropSize = { width: cropRect.width, height: cropRect.height };
    if (ocrResult && typeof ocrResult === 'object') {
      const preserved = {
        ...ocrResult,
        imageSize: ocrResult.imageSize || cropSize,
        ...(Array.isArray(ocrResult.lines) ? { lines: ocrResult.lines } : {}),
      };
      return classifyPauseOcrResult(preserved, { pressesEscape, imageSize: preserved.imageSize });
    }
    return classifyPauseOcrResult(ocrResult, { pressesEscape, imageSize: cropSize });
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

const FRESH_ZONE_WAIT_MS = 300;

/** Whether the player is in a town or hideout, by what the game's log says right now. When in doubt they are not. */
async function isInSafeZoneNow() {
  if (!logWatcher) return false;
  const isUpToDate = await Promise.race([
    logWatcher.refreshNow().catch(() => false),
    new Promise((resolve) => { setTimeout(() => resolve(false), FRESH_ZONE_WAIT_MS); }),
  ]);
  return Boolean(isUpToDate) && isSafeTownOrHideout(logWatcher.currentZone, logWatcher.currentAreaId);
}

async function maybePausePoe2BeforeOpening({ capturedFrame, menuVersion, frameCapturedAt = 0, expectedIdentity } = {}) {
  if (maybePausePoe2BeforeOpening._inFlight) {
    return maybePausePoe2BeforeOpening._inFlight;
  }
  const run = async () => {
    const cfg = loadClientConfig();
    const inSafeZone = await isInSafeZoneNow();
    if (cfg.autoPauseOnOpen === false) return { paused: false, inSafeZone, reason: 'disabled' };
    if (cfg.slimMode) return { paused: false, inSafeZone, reason: 'slim-mode' };
    const identity = expectedIdentity === undefined ? await winInput.getForegroundPoe2Identity() : expectedIdentity;
    // With the game in front the player is playing again, whatever was true when this window was opened.
    if (identity) overlayPausedGame = false;
    else if (modalOrEditInteractive || overlayPausedGame) {
      return { paused: overlayPausedGame === true, inSafeZone, reason: overlayPausedGame === 'maybe' ? 'pause-dispatched-unconfirmed' : 'already-open' };
    }
    if (cfg.skipPauseInTown !== false && inSafeZone) {
      return { paused: false, inSafeZone: true, reason: 'safe-town' };
    }
    const lastDispatchAt = Number(maybePausePoe2BeforeOpening._lastDispatchedAt || 0);
    if (lastDispatchAt > 0 && ((frameCapturedAt && lastDispatchAt >= frameCapturedAt) || (Date.now() - lastDispatchAt < 2500))) {
      // Another concurrent overlay request just dispatched a pause key (after this frame was captured or moments ago).
      // Never reuse a stale pre-pause combat frame to send a second Esc that would unpause the game!
      overlayPausedGame = 'maybe';
      return { paused: false, inSafeZone, reason: 'pause-dispatched-unconfirmed' };
    }
    if (!identity || await winInput.getForegroundPoe2Identity() !== identity) {
      return { paused: false, inSafeZone, reason: 'not-focused' };
    }
    // Its pause menu cannot be recognised, so the key could just as well end the pause.
    if (isGameInAnotherLanguage) return { paused: false, inSafeZone, reason: 'non-english-client' };
    // Avoid an undisclosed initial screenshot even for local-only pause OCR.
    // A screen hotkey already provides its single explicitly authorized frame.
    if (capturedFrame === undefined && !cfg.jitSeen?.screenCapture) return { paused: false, inSafeZone, reason: 'needs-screenshot-consent' };
    const pressesEscape = String(cfg.pauseKey || 'esc').toLowerCase() !== 'p';
    let frame = capturedFrame === undefined ? null : { dataUrl: capturedFrame, menuVersion, capturedAt: frameCapturedAt };
    let pauseState = null;
    if (capturedFrame === undefined && typeof winInput.captureAndOcrPauseScreen === 'function') {
      const preMenuVersion = await winInput.menuVersion(detectInventoryKey());
      const preCapturedAt = Date.now();
      const direct = await winInput.captureAndOcrPauseScreen(identity).catch(() => null);
      if (direct?.code === 'NOT_POE2_FOREGROUND') {
        return { paused: false, inSafeZone, reason: 'not-focused' };
      }
      if (direct?.ok && direct.foregroundIdentity === identity) {
        frame = { dataUrl: null, menuVersion: preMenuVersion, capturedAt: preCapturedAt };
        pauseState = classifyPauseOcrResult(direct.ocr, { pressesEscape, imageSize: direct.imageSize });
      } else if (direct && direct.code !== 'UNSUPPORTED') {
        return { paused: false, inSafeZone, reason: 'ocr-uncertain' };
      }
    }
    if (pauseState === null) {
      if (!frame) frame = await captureGameFrame(identity);
      pauseState = await isPoe2ScreenAlreadyPaused(frame.dataUrl, { pressesEscape });
    }
    if (!frame.menuVersion || frame.menuVersion !== await winInput.menuVersion(detectInventoryKey()) || Date.now() - frame.capturedAt > 3000) {
      return { paused: false, inSafeZone, reason: 'ocr-uncertain' };
    }
    if (pauseState === true && await winInput.getForegroundPoe2Identity() === identity) {
      overlayPausedGame = true;
      return { paused: true, inSafeZone, reason: 'already-paused' };
    }
    if (pauseState === 'panel-open') return { paused: false, inSafeZone, reason: 'panel-open' };
    if (pauseState !== false) return { paused: false, inSafeZone, reason: 'ocr-uncertain' };

    const res = await winInput.sendPauseKey(cfg.pauseKey || 'esc', identity, frame.menuVersion);
    const definiteNoDispatch =
      res?.value === 'not-focused' ||
      res?.value === 'invalid-key' ||
      res?.value === 'modifiers-held' ||
      res?.value === 'screen-changed' ||
      res?.reason === 'not-focused' ||
      (res?.ok === false && res?.value === 'verified-native-helper-required');
    if (res?.ok && res.value === 'dispatched') {
      maybePausePoe2BeforeOpening._lastDispatchedAt = Date.now();
      overlayPausedGame = 'maybe';
      // Public Edition stays strictly 1-frame-clean: never capture a second post-pause screenshot.
      return { paused: false, inSafeZone, reason: 'pause-dispatched-unconfirmed' };
    }
    if (!definiteNoDispatch) {
      // A delayed or lost native acknowledgement (e.g., >1500ms helper timeout) may STILL have delivered
      // the pause key to PoE 2 — record _lastDispatchedAt so a stale combat frame never sends a second toggle!
      maybePausePoe2BeforeOpening._lastDispatchedAt = Date.now();
      overlayPausedGame = 'maybe';
    }
    return { paused: false, inSafeZone, reason: res?.value === 'not-focused' ? 'not-focused' : 'pause-failed' };
  };
  maybePausePoe2BeforeOpening._inFlight = run().finally(() => { maybePausePoe2BeforeOpening._inFlight = null; });
  return maybePausePoe2BeforeOpening._inFlight;
}

// Every hotkey that opens a window counts up. The slower answer of an older one must not replace what the newer one shows.
let newestOpenRequest = 0;
let askScreenshotInFlight = false;

/** Says why a hotkey did nothing in the game, if the app knows it. */
function warnAboutUnreachableGame() {
  if (winInput.isNativeHelperMissing) {
    dispatchToRenderer('overlay:toast', {
      title: 'The Windows Helper Is Not Running',
      detail: 'So PoE2 Companion cannot read items, take screenshots or press keys in the game. A virus scanner may have blocked or removed poe2-win-helper.exe. Allow it there, or install PoE2 Companion again.',
    });
  }
  // Windows keeps programs with normal rights away from a program that runs as administrator.
  if (!winInput.gameRunsAsAdmin) return;
  dispatchToRenderer('overlay:toast', {
    title: 'Path of Exile 2 Runs as Administrator',
    detail: 'So Windows does not let PoE2 Companion read items or press keys in the game. Start the game without administrator rights, or start PoE2 Companion as administrator too.',
  });
}

async function triggerAskMode({ includeItem = false, includeScreenshot = false, triggerKey = '' }) {
  if (!mainWindow || mainWindow.isDestroyed() || !acceptedServicesStarted) return;
  if (includeScreenshot && askScreenshotInFlight) return;
  const request = ++newestOpenRequest;
  let myOpenGen = nextOverlayOpenGen();
  if (includeScreenshot) askScreenshotInFlight = true;
  try {
    const identity = await winInput.getForegroundPoe2Identity();
    if (!identity && triggerKey) warnAboutUnreachableGame();
    const hasAskedForConsent = includeScreenshot && !loadClientConfig().jitSeen?.screenCapture;
    const frameCapturedAt = Date.now();
    const frame = includeScreenshot ? await captureGameFrameWithNotice(identity) : null;
    // Accepting the first-run privacy consent dialog takes focus and bumps overlayOpenGen via hideOverlayCompletely().
    // Refresh myOpenGen so the user's accepted first screenshot hotkey is not silently dropped.
    if (hasAskedForConsent && frame?.ok && request === newestOpenRequest) {
      myOpenGen = overlayOpenGen;
    }
    const screenshotBase64 = frame?.ok ? frame.dataUrl : null;
    const captureError = frame && !frame.ok ? frame.code : null;
    const { text: itemText, status: copyStatus } = includeItem && !captureError && identity
      ? await captureItemFromCursor('price', identity, triggerKey)
      : { text: '', status: 'skipped' };
    if (request !== newestOpenRequest || myOpenGen !== overlayOpenGen) return;
    const pauseInfo = captureError && identity
      ? { paused: false, inSafeZone: isSafeTownOrHideout(logWatcher?.currentZone, logWatcher?.currentAreaId), reason: 'capture-unavailable' }
      : await maybePausePoe2BeforeOpening({ capturedFrame: includeScreenshot ? screenshotBase64 : undefined, frameCapturedAt: frame?.capturedAt || frameCapturedAt, menuVersion: frame?.menuVersion, expectedIdentity: frame?.identity || identity });
    // The player went to another program meanwhile. This window must not take the keyboard from it. (The question about
    // screenshots is a window of the app itself, and the game need not be in front again after it.)
    if (identity && !hasAskedForConsent && await winInput.getForegroundPoe2Identity() !== identity) return;
    if (shutdownInProgress || request !== newestOpenRequest || myOpenGen !== overlayOpenGen) return;
    if (triggerKey && identity) trayOpenedOutsideGame = false;
    dispatchToRenderer('overlay:open-ask', {
      itemText,
      copyStatus,
      screenshotBase64,
      captureError,
      zone: logWatcher ? logWatcher.currentZone : null,
      openGen: myOpenGen,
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
        return pickerFailed || isPoe2GameTitle(fg) || isOverlayTitle(fg) || Boolean(!mainWindow.isDestroyed() && mainWindow.isVisible());
      },
      getClipboardState: () => winInput.getClipboardState(),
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
          const switchedAwayOnCancel = snip.status === 'cancelled' && Boolean(fgAfter && !isPoe2GameTitle(fgAfter) && !isOverlayTitle(fgAfter) && !isTransientWindowsShellTitle(fgAfter));
          if (wasInteractive && !switchedAwayOnCancel) {
            setOverlayInteractive(true);
          } else if (switchedAwayOnCancel) {
            keepModalForOtherApp(isExternalSnipToolTitle(fgAfter));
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

async function triggerPriceCheck({ fromHotkey = false, expectedIdentity = '' } = {}) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const request = ++newestOpenRequest;
  const myOpenGen = nextOverlayOpenGen();
  const identity = await winInput.getForegroundPoe2Identity();
  if (fromHotkey && (!identity || (expectedIdentity && identity !== expectedIdentity))) {
    warnAboutUnreachableGame();
    return;
  }
  const { text: itemText, status: copyStatus } = identity
    ? await captureItemFromCursor('price', identity, activeKeys?.priceCheck || '')
    : { text: '', status: 'not-focused' };
  // An Alt+Tab while the item was copied, or the pause key pressed, must not lead to a window that takes the keyboard
  // from the other program.
  const isGameLeft = async () => fromHotkey && await winInput.getForegroundPoe2Identity() !== identity;
  if (request !== newestOpenRequest || myOpenGen !== overlayOpenGen || await isGameLeft()) return;
  const pauseInfo = await maybePausePoe2BeforeOpening({ expectedIdentity: identity });
  if (await isGameLeft() || shutdownInProgress || request !== newestOpenRequest || myOpenGen !== overlayOpenGen) return;
  if (fromHotkey && identity) trayOpenedOutsideGame = false;
  dispatchToRenderer('overlay:open-price-check', {
    itemText,
    copyStatus,
    fromHotkey,
    ocrRitualText: '',
    zone: logWatcher ? logWatcher.currentZone : null,
    openGen: myOpenGen,
    gamePaused: pauseInfo.paused,
    inSafeZone: pauseInfo.inSafeZone,
    pauseReason: pauseInfo.reason,
  });
  recordFocusBreadcrumb('focus:price-check-open', {
    openGen: myOpenGen,
    pauseReason: pauseInfo.reason,
    fromHotkey: Boolean(fromHotkey),
  });
}

let craftCaptureInFlight = false;
async function triggerCraftCapture({ fromHotkey = false, expectedIdentity = '' } = {}) {
  if (!mainWindow || mainWindow.isDestroyed() || craftCaptureInFlight) return;
  craftCaptureInFlight = true;
  try {
    const identity = await winInput.getForegroundPoe2Identity();
    if (fromHotkey && (!identity || (expectedIdentity && identity !== expectedIdentity))) {
      warnAboutUnreachableGame();
      return;
    }
    const craftHotkey = activeKeys?.craftCapture || 'F3';
    const captureRes = identity
      ? await captureItemFromCursor('craft', identity, craftHotkey)
      : { text: '', status: 'not-focused' };
    const { text: itemText, status: copyStatus } = captureRes;
    if (shutdownInProgress) return;
    if (fromHotkey && !itemText && identity && await winInput.getForegroundPoe2Identity() !== identity) return;
    if (fromHotkey && identity) trayOpenedOutsideGame = false;
    dispatchToRenderer('overlay:open-craft-capture', {
      itemText: itemText || '',
      copyStatus: copyStatus || 'empty',
      clipboardRestoreFailed: Boolean(captureRes.clipboardRestoreFailed),
      fromHotkey: Boolean(fromHotkey),
      hotkey: craftHotkey,
    });
  } finally {
    craftCaptureInFlight = false;
  }
}

async function openDrawerByHotkey() {
  const request = ++newestOpenRequest;
  const identity = await winInput.getForegroundPoe2Identity();
  const myOpenGen = nextOverlayOpenGen();
  const pauseInfo = await maybePausePoe2BeforeOpening({ expectedIdentity: identity });
  // The player left the game while its picture was read, so this window must not take the keyboard from another program.
  if (identity && await winInput.getForegroundPoe2Identity() !== identity) return;
  if (shutdownInProgress || request !== newestOpenRequest || myOpenGen !== overlayOpenGen) return;
  const inGame = identity || isPoe2GameTitle(await winInput.getActiveWindowTitle().catch(() => ''));
  if (shutdownInProgress || request !== newestOpenRequest || myOpenGen !== overlayOpenGen) return;
  if (inGame) {
    trayOpenedOutsideGame = false;
    returnFocusToPoe2OnClose = true;
  }
  dispatchToRenderer('overlay:open-drawer', { tab: 'kb', openGen: myOpenGen, gamePaused: pauseInfo.paused, inSafeZone: pauseInfo.inSafeZone, pauseReason: pauseInfo.reason });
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
    case 'focus-unverified':
      return 'Could not confirm that Path of Exile 2 is in front. Nothing was sent or copied.';
    case 'not-focused':
    case 'focus-lost-after-copy':
      return 'Keep Path of Exile 2 focused to send chat commands.';
    default:
      return 'Could not send the chat command to Path of Exile 2 right now.';
  }
}

const shortcuts = createShortcutRegistry(globalShortcut, (key) => winInput.shortcutHeld(key));
// Whose window is in front: 'game', 'overlay' (one of the app's own), 'other', or 'unknown' until Windows has said so.
let frontWindow = 'unknown';
let movesWithWasd = null; // by the last certain answer of the game's settings
let activeKeys = null; // what workOutHotkeys() found when the shortcuts were set up
let reportedHotkeyProblems = '';
let wantsFocusScopedAutoF2 = false;
let activeFocusScopedAutoF2 = false;
let isF2WatchUnavailable = false;
let autoF2WatchGen = 0;
let autoF2SyncChain = Promise.resolve();
let lastAutoF2RetryAt = 0;
let lastHotkeyCheckAt = 0;
let lastShortcutRetryAt = 0;
let lastMonitorCheckAt = 0;

winInput.onForegroundScopedKey(({ key, identity }) => {
  if (wantsFocusScopedAutoF2 && activeFocusScopedAutoF2 && String(key || '').toUpperCase() === 'F2' && identity) {
    triggerPriceCheck({ fromHotkey: true, expectedIdentity: identity });
  }
});
winInput.onForegroundWatchLost(() => {
  activeFocusScopedAutoF2 = false;
});
// The keys belong to the other program from the moment on in which it comes to the front.
winInput.onForegroundChanged((owner = '') => {
  foregroundTransitionGen += 1;
  osFgEventGen += 1;
  if (owner && owner !== 'shell' && owner !== 'game' && owner !== String(process.pid)) {
    externalAppSeenGen += 1;
  }
  if (focusPollTimer) syncPoe2FocusAndMacros().catch(() => {});
});
winInput.onClipboardLost(() => {
  dispatchToRenderer('overlay:toast', {
    title: 'Check Your Clipboard',
    detail: 'The Windows helper stopped before it could put your clipboard back after a chat command. Copy your text or picture again before you paste.',
  });
});

/** Tells the page which keys do not work, as soon as the player can see it. An empty list means that all is well again. */
function reportHotkeyProblems() {
  if (!canPlayerSeeOverlay()) return;
  const problems = shortcuts.listProblems();
  if (problems.join('\n') === reportedHotkeyProblems) return;
  reportedHotkeyProblems = problems.join('\n');
  sendToRenderer('overlay:hotkey-errors', problems);
}

function syncFocusScopedAutoF2State(desiredOn) {
  const myGen = ++autoF2WatchGen;
  if (!desiredOn) {
    activeFocusScopedAutoF2 = false;
  }
  autoF2SyncChain = autoF2SyncChain.catch(() => {}).then(async () => {
    if (myGen !== autoF2WatchGen) return;
    const shouldWatch = Boolean(wantsFocusScopedAutoF2 && desiredOn);
    try {
      const res = await winInput.setForegroundScopedKey(shouldWatch ? 'F2' : '');
      // Reconcile against latest desired state: never send OFF from a superseded registration while wantsFocusScopedAutoF2 is true!
      if (myGen !== autoF2WatchGen) {
        if (!wantsFocusScopedAutoF2 && shouldWatch && res?.ok) {
          await winInput.setForegroundScopedKey('').catch(() => {});
        }
        return;
      }
      activeFocusScopedAutoF2 = shouldWatch && Boolean(res?.ok);
      const wasUnavailable = isF2WatchUnavailable;
      isF2WatchUnavailable = shouldWatch && !res?.ok;
      if (isF2WatchUnavailable !== wasUnavailable) {
        diagLog?.record('main', 'hotkey:f2-watch', { available: !isF2WatchUnavailable, value: res?.value || null });
        applyShortcuts(loadClientConfig());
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

const listChatKeys = (cfg) => (cfg.quickChatHotkeys || [])
  .map((entry) => ({ key: String(entry?.key || '').trim(), command: String(entry?.command || '').trim() }))
  .filter(({ key, command }) => key && command);

/** The keys that really work: the player's own, or others where the usual ones would get in the way of WASD movement. */
function workOutHotkeys(cfg, wasdDetected = movesWithWasd) {
  const { itemAsk, screenAsk, bothAsk, drawer, connectedZones, toggleZoneMinimize, editHud } = cfg.hotkeys;
  const usedInGame = wasdDetected === true ? detectPoe2BoundFunctionKeys() : [];
  const fixed = [drawer, connectedZones, toggleZoneMinimize, editHud, ...listChatKeys(cfg).map(({ key }) => key), ...usedInGame];
  const priceCheck = resolveEffectivePriceCheckHotkey({
    wasdDetected,
    savedHotkey: cfg.hotkeys.priceCheck,
    customized: Boolean(cfg.priceCheckHotkeyCustomized),
    f2BoundInGame: [...fixed, itemAsk, screenAsk, bothAsk].some((key) => canonicalHotkey(key) === 'F2'),
  });
  const savedCraft = normalizePriceCheckHotkey(cfg.hotkeys.craftCapture, 'F3');
  const customAskKeys = ['itemAsk', 'screenAsk', 'bothAsk']
    .filter((k) => cfg.hotkeys[k] && (cfg.askHotkeysCustomized?.[k] || canonicalHotkey(cfg.hotkeys[k]) !== canonicalHotkey(ASK_HOTKEY_DEFAULTS[k])))
    .map((k) => cfg.hotkeys[k]);
  const craftTaken = new Set([priceCheck, ...customAskKeys, ...fixed].map((k) => canonicalHotkey(k)).filter(Boolean));
  const craftCapture = (!craftTaken.has(canonicalHotkey(savedCraft)))
    ? savedCraft
    : (['F3', 'F4', 'F6', 'F7', 'F8', 'F10', 'F11'].find((k) => !craftTaken.has(canonicalHotkey(k))) || savedCraft);
  const ask = resolveAskHotkeys({ wasdDetected, saved: cfg.hotkeys, customized: cfg.askHotkeysCustomized, taken: [priceCheck, craftCapture, ...fixed] });
  return { ...ask, priceCheck, craftCapture, drawer, connectedZones, toggleZoneMinimize, editHud };
}

/** Which Ask keys the player chose. An empty one goes back to the automatic key; what is no key is left out. */
function readAskHotkeys(hotkeys, customizedBefore) {
  const next = { ...hotkeys };
  const askHotkeysCustomized = { ...customizedBefore };
  for (const [action, usual] of Object.entries(ASK_HOTKEY_DEFAULTS)) {
    if (hotkeys[action] === undefined) continue;
    const isChosen = Boolean(String(hotkeys[action] || '').trim());
    const key = isChosen ? normalizePriceCheckHotkey(hotkeys[action], '') : usual;
    if (key) {
      next[action] = key;
      askHotkeysCustomized[action] = isChosen;
    } else {
      delete next[action];
    }
  }
  return { hotkeys: next, askHotkeysCustomized };
}

/** The saved settings together with everything the page has to know about the keys. */
function toPageConfig(cfg, keys) {
  return {
    ...cfg,
    autoStartSupported: supportsAutoStart(),
    ...(logWatcher && { guideVisits: logWatcher.guideVisits, guideOffline: !logWatcher.filePath }),
    hotkeys: { ...cfg.hotkeys, priceCheck: keys.priceCheck },
    poe2WasdDetected: movesWithWasd,
    effectivePriceCheckHotkey: keys.priceCheck,
    effectivePriceCheckHotkeyDisplay: formatHotkeyDisplay(keys.priceCheck),
    effectiveHotkeys: keys,
    effectiveHotkeyDisplays: Object.fromEntries(Object.entries(keys).map(([action, key]) => [action, key ? formatHotkeyDisplay(key) : ''])),
    hotkeyErrors: shortcuts.listProblems(),
  };
}

/**
 * Finds out which keys work now, for example after the player went over to WASD movement in the game, and sets the
 * shortcuts up again if they changed. Saves an automatic price check key, and that the player has to be told once.
 */
function syncHotkeys(cfg, { persist = true, setUpAnyway = false } = {}) {
  movesWithWasd = detectPoe2WasdMode() ?? movesWithWasd;
  const keys = workOutHotkeys(cfg);
  const patch = {};
  if (persist && movesWithWasd !== null) {
    if (!cfg.priceCheckHotkeyCustomized && cfg.hotkeys.priceCheck !== keys.priceCheck) {
      patch.hotkeys = { priceCheck: keys.priceCheck };
      patch.wasdAutoSwitchedNoticePending = movesWithWasd && keys.priceCheck === 'F2';
    }
    if (Boolean(cfg.movesWithWasd) !== movesWithWasd) {
      const usual = workOutHotkeys(cfg, false);
      patch.movesWithWasd = movesWithWasd;
      patch.wasdAutoSwitchedNoticePending = Object.keys(keys).some((action) => keys[action] !== usual[action]);
    }
  }
  const isSaved = Object.keys(patch).length > 0;
  const current = isSaved ? saveClientConfig(patch) : cfg;
  const isChanged = Boolean(activeKeys) && JSON.stringify(activeKeys) !== JSON.stringify(keys);
  if (setUpAnyway || isChanged) {
    setUpShortcuts(current, keys);
    updateTrayStatusMenu();
  }
  if (isSaved || isChanged) sendToRenderer('overlay:client-config-updated', toPageConfig(current, keys));
  return { cfg: current, keys };
}

const chatKeyPressedAt = new Map();

function sendChatKey(key, command) {
  const now = Date.now();
  if (now - (chatKeyPressedAt.get(key) || 0) < 400) return;
  chatKeyPressedAt.set(key, now);
  winInput.sendChatCommand(command).then((res) => {
    if (!res?.ok) {
      const unconfirmed = res?.value === 'timeout' || res?.value === 'bridge exited';
      dispatchToRenderer('overlay:toast', {
        title: `Chat Macro ${unconfirmed ? 'Not Confirmed' : 'Skipped'} (${key})`,
        detail: describeChatFailure(res?.value),
      });
    } else if (res?.clipboardRestoreFailed) {
      dispatchToRenderer('overlay:toast', {
        title: `Chat Macro Sent (${key})`,
        detail: 'Command sent, but Windows clipboard could not be restored automatically while another app held the clipboard.',
      });
    }
  }).catch(() => {});
}

/** All shortcuts of the app. Each is only active while a window is in front in which the player can mean it. */
function listShortcuts(cfg, keys) {
  const inGame = frontWindow === 'game' || frontWindow === 'unknown';
  const inOwnWindow = inGame || frontWindow === 'overlay';
  const ask = (includeItem, includeScreenshot, triggerKey) => () => triggerAskMode({ includeItem, includeScreenshot, triggerKey });
  // The helper sees no F2 in a game that runs as administrator. A normal shortcut does, and can say what is wrong.
  const isF2Watched = wantsFocusScopedAutoF2 && !isF2WatchUnavailable && !winInput.gameRunsAsAdmin;
  return [
    { id: 'itemAsk', name: 'Ask Item', key: keys.itemAsk, isActive: inOwnWindow, canChange: true, run: ask(true, false, keys.itemAsk) },
    { id: 'screenAsk', name: 'Ask Screen', key: keys.screenAsk, isActive: inOwnWindow, canChange: true, run: ask(false, true, keys.screenAsk) },
    { id: 'bothAsk', name: 'Ask Both', key: keys.bothAsk, isActive: inOwnWindow, canChange: true, run: ask(true, true, keys.bothAsk) },
    { id: 'priceCheck', name: 'Price Check', key: isF2Watched ? '' : keys.priceCheck, isActive: inGame, canChange: true, run: () => triggerPriceCheck({ fromHotkey: true }) },
    { id: 'craftCapture', name: 'Craft Capture', key: keys.craftCapture || 'F3', isActive: inGame, canChange: true, run: () => triggerCraftCapture({ fromHotkey: true }) },
    { id: 'drawer', name: 'Open Overlay', key: keys.drawer, isActive: inOwnWindow || (cfg.onlyShowInPoe2 === false && frontWindow !== 'browser'), run: openDrawerByHotkey },
    { id: 'connectedZones', name: 'Connected Zones', key: keys.connectedZones, isActive: inOwnWindow, run: () => dispatchToRenderer('overlay:toggle-connected-zones') },
    { id: 'toggleZoneMinimize', name: 'Minimize Zone Guide', key: keys.toggleZoneMinimize, isActive: inOwnWindow, run: () => dispatchToRenderer('overlay:toggle-zone-minimize') },
    { id: 'editHud', name: 'Move HUD', key: keys.editHud, isActive: inOwnWindow, run: () => { if (frontWindow === 'game') trayOpenedOutsideGame = false; dispatchToRenderer('overlay:toggle-hud-edit'); } },
    ...listChatKeys(cfg).map(({ key, command }, index) => (
      { id: `chat${index}`, name: `the chat command ${command}`, key, isActive: frontWindow === 'game', canChange: true, run: () => sendChatKey(key, command) }
    )),
  ];
}

function applyShortcuts(cfg, options) {
  if (shutdownInProgress || !activeKeys) return;
  shortcuts.apply(listShortcuts(cfg, activeKeys), options);
  reportHotkeyProblems();
}

function setUpShortcuts(cfg, keys) {
  if (shutdownInProgress) return;
  activeKeys = keys;
  // An automatic F2 is not taken from Windows, because File Explorer and Excel use it as well. The helper only watches it
  // while the game is in front.
  const wantsWatch = !cfg.priceCheckHotkeyCustomized && keys.priceCheck === 'F2';
  if (!wantsWatch) isF2WatchUnavailable = false;
  if (wantsWatch !== wantsFocusScopedAutoF2) {
    wantsFocusScopedAutoF2 = wantsWatch;
    syncFocusScopedAutoF2State(wantsWatch);
  }
  applyShortcuts(cfg, { retry: true });
}

const registerPrimaryHotkeys = (cfg) => syncHotkeys(cfg, { setUpAnyway: true });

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

let focusCheck = null;
let nextFocusCheck = null;

/** Looks which window is in front, never twice at once. Resolves when a look that began after the call is done. */
function syncPoe2FocusAndMacros() {
  if (!focusCheck) {
    focusCheck = checkFrontWindow().finally(() => { focusCheck = null; });
    return focusCheck;
  }
  nextFocusCheck ||= focusCheck.catch(() => {}).then(() => {
    nextFocusCheck = null;
    return syncPoe2FocusAndMacros();
  });
  return nextFocusCheck;
}

let unansweredTitles = 0;
let unansweredIdentities = 0;
let hasOverlayBeenInFront = false; // since it was opened

async function checkFrontWindow() {
  const openedAt = focusCheckGen;
  let observedAt = foregroundTransitionGen;
  const current = () => !shutdownInProgress && openedAt === focusCheckGen && observedAt === foregroundTransitionGen;
  const answer = await winInput.getActiveWindowTitle({ whenUnknown: null });
  if (!current()) return;
  // A helper that is busy or just starting again says nothing about the window in front.
  unansweredTitles = answer === null ? unansweredTitles + 1 : 0;
  if (answer === null && unansweredTitles < 4) return;
  const title = String(answer || '').trim();
  if (title !== observedForegroundTitle) {
    observedForegroundTitle = title;
    observedAt = ++foregroundTransitionGen;
    if (typeof backdropPending === 'boolean' && backdropPending && typeof externalAppSeenGen === 'number' &&
        title && !isPoe2GameTitle(title) && !isOverlayTitle(title) &&
        (typeof isTransientWindowsShellTitle !== 'function' || !isTransientWindowsShellTitle(title))) {
      externalAppSeenGen += 1;
    }
  }
  const gameTitle = isPoe2GameTitle(title);
  const identity = gameTitle && await winInput.getForegroundPoe2Identity({ onTimeout: 'timeout' });
  if (!current()) return;
  unansweredIdentities = identity === 'timeout' ? unansweredIdentities + 1 : 0;
  if (unansweredIdentities && unansweredIdentities < 4) return;
  const inPoe2 = gameTitle && !unansweredIdentities && Boolean(identity || winInput.gameRunsAsAdmin || winInput.isNativeHelperMissing);
  if (!current()) return;
  const inOverlay = isOverlayTitle(title);
  const inTradeWin = tradeBrowser.isTradeWindowFocused();
  const wasInGame = frontWindow === 'game';
  // An untitled tray menu interrupts game hotkeys but preserves its focus history.
  const overTray = gameBehindTray && answer !== null && !title
    && await winInput.getForegroundOwner().catch(() => 'unknown') === String(process.pid);
  if (!current()) return;
  gameBehindTray = inPoe2 || overTray;
  // External Trade affects visibility only. Browser shortcuts belong to the browser.
  const browser = TRADE_TITLE_RE.test(title) || (externalTradeHandoff && /\b(?:firefox|chrome|edge|brave|opera|vivaldi)\b/i.test(title));
  frontWindow = inPoe2 ? 'game' : inOverlay || tradeBrowser.isTradeWindowFocused() ? 'overlay' : browser ? 'browser' : 'other';
  lastPoe2Focused = inPoe2;
  if (inOverlay && mainWindow?.isFocused()) hasOverlayBeenInFront = true;
  // The player went back into the game while the window stayed open, so nobody knows any more whether it is paused.
  if (inPoe2 && modalOrEditInteractive && hasOverlayBeenInFront && openedAt === focusCheckGen) overlayPausedGame &&= 'maybe';

  const nowMs = Date.now();
  let cfg = loadClientConfig();
  if (nowMs - lastHotkeyCheckAt >= 2500) {
    lastHotkeyCheckAt = nowMs;
    cfg = syncHotkeys(cfg).cfg;
    syncSavedSettings(cfg);
    if (configFile.unsavedForMs() > 10000) {
      warnAboutSettings('Settings Not Saved', 'Windows does not let PoE2 Companion write its settings file. Until that works, your settings and campaign progress are lost when you close the app. Check that the disk is not full and that no other program has the file open.');
    }
  }
  const isRetryDue = inPoe2 && (!wasInGame || nowMs - lastShortcutRetryAt >= 5000);
  if (isRetryDue) lastShortcutRetryAt = nowMs;
  if (inPoe2 && !wasInGame && wantsFocusScopedAutoF2) {
    await winInput.getForegroundPoe2Identity(); // also finds out whether the game runs as administrator
    if (!current()) return;
  }
  applyShortcuts(cfg, { retry: isRetryDue });

  if (inPoe2 && wantsFocusScopedAutoF2 && !activeFocusScopedAutoF2 && nowMs - lastAutoF2RetryAt >= 3000) {
    lastAutoF2RetryAt = nowMs;
    registerFocusScopedAutoF2();
  }

  if (inPoe2) {
    if (lastPoe2Running !== true) {
      lastPoe2Running = true;
      updateTrayStatusMenu();
    }
    lastRunningCheckAt = nowMs;
    if (!wasInGame || nowMs - lastMonitorCheckAt >= 3000) {
      lastMonitorCheckAt = nowMs;
      await followGameMonitor();
      if (!current()) return;
    }
  } else if (lastPoe2Running === null || nowMs - lastRunningCheckAt >= 2500) {
    lastRunningCheckAt = nowMs;
    const runningNow = await winInput.isPoe2Running().catch(() => false);
    if (!current()) return;
    if (runningNow !== lastPoe2Running) {
      lastPoe2Running = runningNow;
      updateTrayStatusMenu();
    }
  }

  if (!mainWindow || mainWindow.isDestroyed()) return;
  // Slow monitor/identity replies can outlive the foreground that initiated them.
  if (inPoe2 && identity && modalOrEditInteractive &&
      !mainWindow.isFocused() && Date.now() >= suppressBlurCloseUntil && !modalFocusAuxiliaryBusy() && !backdropPending) {
    const latestTitle = await winInput.getActiveWindowTitle({ whenUnknown: null });
    if (!current() || !isPoe2GameTitle(latestTitle)) return;
  }
  if (!inPoe2) tradeReturnedToGame = false;
  const snipperActive = !inPoe2 && !inOverlay && await isExternalSnipToolFocused(title, { allowProcessProbe: true });
  let fgOwner = '';
  if (current() && !inPoe2 && !inOverlay && !inTradeWin && !snipperActive && modalOrEditInteractive &&
      (!title || isTransientWindowsShellTitle(title))) {
    fgOwner = await winInput.getForegroundOwner().catch(() => 'unknown');
  }
  const otherAppFg = isOtherExternalAppForeground(title, fgOwner);
  if (backdropPending && !inPoe2 && !inOverlay && !inTradeWin && (snipperActive || otherAppFg)) {
    externalAppSeenGen += 1;
  }
  if (current()) showOverlayWhereItBelongs(title, cfg, { inPoe2, inOverlay, inTradeWin,
    verifiedGame: Boolean(identity && identity !== 'timeout'), observedGeneration: openedAt, snipperActive,
    otherAppForeground: otherAppFg });
  showUnseenToasts();
  reportHotkeyProblems();
}

function showOverlayWhereItBelongs(title, cfg, { inPoe2, inOverlay, inTradeWin, verifiedGame, observedGeneration, snipperActive = false, otherAppForeground = isOtherExternalAppForeground(title) }) {
  const inPob = /path of building/i.test(title);
  if (inPob && !modalOrEditInteractive) {
    hideOverlayCompletely();
    return;
  }
  if (snipInProgress) {
    return;
  }
  if (!inPoe2 && !inOverlay && (snipperActive || isExternalSnipToolTitle(title))) {
    keepModalForOtherApp(true);
    return;
  }
  restorePassiveHudAfterSnip();
  if (modalOrEditInteractive && externalSnipActive) {
    externalSnipActive = false;
    if (!inPoe2 && (inOverlay || !otherAppForeground)) {
      if (inOverlay) externalAppBackgrounded = false;
      overlayInputYielded = false;
      overlayLowered = false;
      mainWindow.setAlwaysOnTop(true, 'screen-saver');
      mainWindow.setIgnoreMouseEvents(false);
    }
  }
  if (cfg.onlyShowInPoe2 === false && !modalOrEditInteractive) {
    if (!mainWindow.isVisible()) {
      mainWindow.setAlwaysOnTop(true, 'screen-saver');
      mainWindow.showInactive();
    }
    return;
  }

  if (modalOrEditInteractive) {
    if (externalTradeHandoff) {
      const tradeLaunchExpired = typeof externalLaunchAt === 'number' && externalLaunchAt > 0 && Date.now() - externalLaunchAt >= 2500;
      if (inOverlay && mainWindow.isFocused()) restoreFocusedModal();
      else if (inPoe2 && (externalTradeSawOtherApp || tradeLaunchExpired)) raisePanelAboveGame();
      else if (!inPoe2 && !inOverlay && !inTradeWin && otherAppForeground) {
        // Browser loading and unrelated apps both leave the panel open, but
        // backgrounded. Keep native Trade/game hotkey scoping separate.
        // The game itself is still in front while a slow browser starts.
        externalTradeSawOtherApp = true;
        keepModalForOtherApp();
      }
      return;
    }
    if (modalFocusAuxiliaryBusy()) return;
    if (inOverlay && mainWindow.isFocused()) restoreFocusedModal();
    else if (inPoe2 && closeWhenGameAlreadyFocused(observedGeneration, verifiedGame === true)) return;
    else if (inPoe2 && externalAppBackgrounded && !backdropPending && !mainWindow.isFocused()) raisePanelAboveGame();
    else if (!inPoe2 && !inOverlay && !inTradeWin && !mainWindow.isFocused() && otherAppForeground) {
      if (backdropPending) {
        if (typeof externalAppSeenGen === 'number') externalAppSeenGen += 1;
      } else {
        keepModalForOtherApp();
        return;
      }
    } else if (!inPoe2 && !inOverlay && !inTradeWin && !otherAppForeground && !externalSnipActive && overlayInputYielded) {
      overlayInputYielded = false;
      mainWindow.setIgnoreMouseEvents(false);
    }
    if (!mainWindow.isVisible()) mainWindow.showInactive();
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

let overlayArea = null; // the display the overlay is on

/** Puts the overlay on a display, one pixel short of its height: Windows would paint a title bar on a full screen window. */
function placeOverlay({ x, y, width, height }) {
  overlayArea = { x, y, width, height };
  mainWindow.setBounds({ x, y, width, height: Math.max(400, height - 1) });
}

async function followGameMonitor() {
  const area = await winInput.getPoe2MonitorArea();
  if (!area || !mainWindow || mainWindow.isDestroyed()) return;
  const { bounds } = screen.getDisplayMatching(screen.screenToDipRect(null, area));
  if (['x', 'y', 'width', 'height'].some((side) => bounds[side] !== overlayArea[side])) placeOverlay(bounds);
}

function createWindow() {
  rendererReady = false;
  // Startup book grants may already be queued by the accepted services.

  mainWindow = new BrowserWindow({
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

  placeOverlay(screen.getPrimaryDisplay().bounds); // until the game shows on which display it is
  for (const event of ['display-added', 'display-removed', 'display-metrics-changed']) {
    screen.on(event, () => {
      if (mainWindow && !mainWindow.isDestroyed()) placeOverlay(screen.getDisplayMatching(overlayArea).bounds);
    });
  }
  mainWindow.setMenu(null);
  mainWindow.webContents.on('context-menu', (_event, params) => {
    const items = buildSpellcheckMenuTemplate(mainWindow.webContents, params);
    if (!items.length) return;
    const menu = Menu.buildFromTemplate(items);
    contextMenuOpen = true;
    menu.popup({ window: mainWindow, callback: () => { contextMenuOpen = false; } });
  });
  mainWindow.setMenuBarVisibility(false);
  mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  mainWindow.setIgnoreMouseEvents(true, { forward: true });

  // Keep the existing passive-window frame guard; an open panel is kept when another app takes focus.
  mainWindow.on('blur', () => {
    foregroundTransitionGen += 1;
    overlayBlurGen += 1;
    if (legalWelcomeActive || !acceptedServicesStarted) return;
    if (contextMenuOpen || isFlushingFrame || !mainWindow || mainWindow.isDestroyed()) return;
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

    suspendOverlayEscape();
    // Identify whether the destination is a snipping tool before lowering so
    // external snips never drop topmost or hide the Companion.
    if (!modalFocusAuxiliaryBusy()) {
      returnFocusToPoe2OnClose = false;
    }
    const blurGen = focusCheckGen;
    const blurForeground = foregroundTransitionGen;
    const blurCurrent = () => blurGen === focusCheckGen && blurForeground === foregroundTransitionGen && modalOrEditInteractive && !backdropPending &&
      mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFocused() && !modalFocusAuxiliaryBusy();
    const resolveBlurTarget = async (allowGameClose) => {
      if (!blurCurrent()) return;
      const title = String(await winInput.getActiveWindowTitle().catch(() => '')).trim();
      if (!blurCurrent()) return;
      if (isPoe2GameTitle(title)) {
        if (!allowGameClose || Date.now() < suppressBlurCloseUntil || typeof winInput.getForegroundPoe2Identity !== 'function') return;
        const verified = Boolean(await winInput.getForegroundPoe2Identity().catch(() => null));
        if (!verified || !blurCurrent()) return;
        const latestTitle = await winInput.getActiveWindowTitle().catch(() => '');
        if (blurCurrent() && isPoe2GameTitle(latestTitle)) closeWhenGameAlreadyFocused(blurGen, true);
        return;
      }
      if (isOverlayTitle(title) || tradeBrowser.isTradeWindowFocused()) return;
      const snipper = await isExternalSnipToolFocused(title, { allowProcessProbe: true });
      if (!blurCurrent()) return;
      let fgOwner = '';
      if (!snipper && (!title || isTransientWindowsShellTitle(title))) {
        fgOwner = await winInput.getForegroundOwner().catch(() => 'unknown');
      }
      if (blurCurrent() && (snipper || isOtherExternalAppForeground(title, fgOwner))) keepModalForOtherApp(snipper);
    };
    if (!backdropPending && !modalFocusAuxiliaryBusy()) void resolveBlurTarget(false);
    setTimeout(() => { void resolveBlurTarget(true); }, 110);
  });

  mainWindow.on('focus', () => {
    foregroundTransitionGen += 1;
    if (mainWindow?.isFocused()) restoreFocusedModal(true);
  });

  mainWindow.webContents.on('render-process-gone', (_event, { reason }) => recoverPage(reason));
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

const MAX_PAGE_RESTARTS = 3;
const PAGE_RESTART_WINDOW_MS = 5 * 60 * 1000;
let pageRestarts = [];

/** The page stopped working. Its window covers the whole screen, so it must not catch clicks until the page is back. */
function recoverPage(reason) {
  if (shutdownInProgress || reason === 'clean-exit' || !mainWindow || mainWindow.isDestroyed()) return;
  diagLog?.record('main', 'page:gone', { reason });
  rendererReady = false;
  modalOrEditInteractive = false;
  lastHoverAllowClick = false;
  overlayPausedGame = false;
  returnFocusToPoe2OnClose = false;
  externalTradeHandoff = false;
  externalSnipActive = false;
  focusCheckGen += 1;
  winInput.setInteractiveSession(focusCheckGen);
  hideOverlayCompletely();
  pageRestarts = pageRestarts.filter((at) => Date.now() - at < PAGE_RESTART_WINDOW_MS);
  if (pageRestarts.length >= MAX_PAGE_RESTARTS) {
    dialog.showErrorBox('PoE2 Companion stopped working', 'The window of PoE2 Companion stopped several times in a row. Your settings and progress are saved. Quit PoE2 Companion with its icon next to the Windows clock, then start it again.');
    return;
  }
  pageRestarts.push(Date.now());
  mainWindow.webContents.reload();
}

function logClickBoundary() {
  try { return { session: logWatcher.guideSession, streamId: logWatcher.streamId, offset: fs.statSync(logWatcher.filePath).size }; }
  catch { return { at: Date.now() }; }
}

function supportsAutoStart() {
  return app.isPackaged && ['win32', 'darwin'].includes(process.platform);
}

let appliedAutoStart;
let registrationCheckPending = false;
function syncSavedSettings(cfg, checkRegistration = false, quitting = false) {
  registrationCheckPending ||= checkRegistration && process.platform === 'win32' && app.isPackaged;
  if (configFile.hasPendingWrite()) return;
  if (!quitting && logWatcher && String(logWatcher.customPath || '').trim() !== String(cfg.clientLogPath || '').trim()) {
    logWatcher.setPath(cfg.clientLogPath);
  }
  const enabled = Boolean(cfg.autoStartWithPoe2);
  const refresh = registrationCheckPending && enabled && appliedAutoStart;
  if (enabled !== appliedAutoStart || cfg.autoStartPending || refresh) {
    const pending = !applyAutoStartSetting(enabled, refresh);
    if (supportsAutoStart() && Boolean(cfg.autoStartPending) !== pending) {
      const saved = saveClientConfig({ autoStartPending: pending });
      if (!quitting) sendToRenderer('overlay:client-config-updated', toPageConfig(saved, activeKeys || workOutHotkeys(saved)));
    }
    if (!quitting) updateTrayStatusMenu();
    if (pending) return false;
  }
  registrationCheckPending = false;
}

function applyAutoStartSetting(enabled, refreshPath = false) {
  if (!supportsAutoStart()) {
    appliedAutoStart = Boolean(enabled);
    return true;
  }
  try {
    const exePath = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
    // Chromium omits switches from launchItems.args. Windows can also
    // disable the registered command independently in Task Manager.
    const registeredItem = ({ launchItems, openAtLogin }) => {
      const matches = (launchItems || []).filter(item => {
        const registered = item.executablePath || item.path;
        if (registered?.toLowerCase() !== exePath.toLowerCase()) return false;
        if (item.args?.length) return item.args.length === 1 && item.args[0].toLowerCase() === '--autostart';
        // Electron compares the entire command case-sensitively, even though
        // Windows accepts either spelling of the path. Check the stored spelling.
        return openAtLogin || (registered !== exePath && app.getLoginItemSettings({ path: registered, args: ['--autostart'] }).openAtLogin);
      });
      // Prefer an explicit command, otherwise consider all indistinguishable
      // empty-argument rows before reporting a disabled registration.
      const explicit = matches.filter(item => item.args?.length);
      const candidates = explicit.length ? explicit : matches;
      return candidates.find(item => item.enabled !== false) || candidates[0];
    };
    if (refreshPath || (process.platform === 'win32' && enabled && appliedAutoStart)) {
      const existing = registeredItem(app.getLoginItemSettings({ path: exePath, args: ['--autostart'] }));
      // A registered command disabled in Task Manager is a Windows choice.
      // Only a failed write below should create a retry.
      if (existing) return true;
      // A missing or moved command needs a fresh registration. Remember
      // that it was never applied if Windows leaves the new entry disabled.
      appliedAutoStart = false;
    }
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      enabled: Boolean(enabled),
      path: exePath,
      args: ['--autostart'],
    });
    if (process.platform === 'win32') {
      const { openAtLogin, launchItems } = app.getLoginItemSettings({ path: exePath, args: ['--autostart'] });
      if (enabled && Array.isArray(launchItems)) {
        const item = registeredItem({ launchItems, openAtLogin });
        if (!item || item.enabled === false) {
          return false;
        }
      }
      if (openAtLogin !== Boolean(enabled)) return false;
    }
    appliedAutoStart = Boolean(enabled);
    return true;
  } catch {
    return false; // Keep the pending change for the next settings sync.
  }
}

function updateTrayStatusMenu() {
  if (!tray) return;
  if (!acceptedServicesStarted) {
    tray.setToolTip(releaseStatus || 'PoE2 Companion - Review the welcome agreement');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Review Welcome Agreement', click: () => { if (legalWelcomeActive) showLegalWelcomeWindow(); } },
      revertTrayItem(),
      { label: 'Quit PoE2 Companion', click: () => app.quit() },
    ]));
    return;
  }
  const cfg = loadClientConfig();
  const keys = activeKeys || workOutHotkeys(cfg);
  const show = (action) => (keys[action] ? formatHotkeyDisplay(keys[action]) : 'no key');
  const isRunning = Boolean(lastPoe2Running);
  const statusLabel = isRunning
    ? '● Active — Path of Exile 2 Detected'
    : '○ Not Running — No Path of Exile 2 Window Detected';
  tray.setToolTip(releaseStatus || (
    isRunning
      ? `PoE2 Companion v${app.getVersion()} — Active (Path of Exile 2 Running)`
      : `PoE2 Companion v${app.getVersion()} — Not Running (No Path of Exile 2 Window Detected)`
  ));

  // Electron's hidden tray window can itself own foreground while the menu
  // is open. Its PID alone is never evidence that the game was in front.
  const fromTray = action => async () => {
    const generation = focusCheckGen;
    const owner = await winInput.getForegroundOwner().catch(() => 'unknown');
    const title = owner === String(process.pid) ? await winInput.getActiveWindowTitle({ whenUnknown: null }).catch(() => null) : null;
    const gameBehindMenu = title != null && (isPoe2GameTitle(title) || (!title.trim() && gameBehindTray));
    if (generation !== focusCheckGen) return;
    trayOpenedOutsideGame = owner !== 'game' && !gameBehindMenu;
    if (!modalOrEditInteractive) returnFocusToPoe2OnClose = !trayOpenedOutsideGame;
    return action();
  };
  const drawer = tab => fromTray(() => openDrawerWithGen(tab));
  const menu = Menu.buildFromTemplate([
    { label: statusLabel, enabled: false },
    { type: 'separator' },
    { label: 'Open PoE2 Companion Window', click: drawer('ask') },
    { label: 'Build Advisor & PoB2 Lab', click: drawer('build') },
    { label: `Ask AI (${show('itemAsk')} / ${show('screenAsk')} / ${show('bothAsk')})`, click: fromTray(() => triggerAskMode({})) },
    { label: `Price Check & Waystone Danger (${show('priceCheck')})`, click: fromTray(() => triggerPriceCheck()) },
    { label: 'AI Provider & API Key Setup', click: drawer('aiSetup') },
    { label: `Move & Resize HUD (${show('editHud')})`, click: fromTray(() => dispatchToRenderer('overlay:toggle-hud-edit')) },
    { label: 'Starter Guide & Tutorial', click: fromTray(() => dispatchToRenderer('overlay:open-tutorial')) },
    { label: 'Settings', click: drawer('settings') },
    { type: 'separator' },
    revertTrayItem(),
    {
      label: cfg.autoStartPending ? 'Auto-Start With Windows (Pending)' : 'Auto-Start With Windows (Idle Until PoE 2 Opens)',
      type: 'checkbox',
      enabled: supportsAutoStart(),
      checked: Boolean(cfg.autoStartWithPoe2) !== Boolean(cfg.autoStartPending),
      click: (item) => {
        if (!supportsAutoStart()) return;
        const next = saveClientConfig({ autoStartWithPoe2: Boolean(item.checked) });
        if (syncSavedSettings(next, true) === false) {
          tellWhenVisible({ title: 'Auto-Start Pending', detail: 'Windows could not apply Auto-Start. Check Startup Apps and permissions. The app will retry.' });
        }
        updateTrayStatusMenu();
      },
    },
    { label: 'Quit PoE2 Companion', click: () => app.quit() },
  ]);

  tray.setContextMenu(menu);
}

function createTray() {
  // Electron cannot read SVG here. It finds the larger picture for scaled displays (@2x) by itself.
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'tray-icon.png')));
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
          openDrawerWithGen('build');
        }
      },
      onInstallProgress: (payload) => sendToRenderer('overlay:pob-install-progress', payload),
    });
  }
  if (cfg.pobCustomDir) pobBridge.setCustomDir(cfg.pobCustomDir);
  appliedAutoStart = Boolean(cfg.autoStartWithPoe2) && !cfg.autoStartPending;
  syncSavedSettings(cfg, true);
  const currentLeague = await startEmbeddedLocalApi();
  winInput.cancelShutdown();
  winInput.start();
  warmPobDiscoveryCache();

  logWatcher = new ClientLogWatcher(cfg.clientLogPath, () => winInput.getPoe2ExecutablePath(), {
    lastCharacter: () => loadClientConfig().autoCharacter?.name || '',
    isOwnCharacter: (name) => pobBridge.hasSavedBuildOf(name),
    collectedRewards: (name, levels, initial) => {
      const cfg = loadClientConfig();
      const last = levels.at(-1);
      // Level events are committed at the end of a login or poll. Use the
      // same recreation decision while attributing books inside that batch.
      if (last && noteCharacterLevel(cfg, { ...last, levels, initial }, last.at).startedOver) return [];
      return new Map(Object.entries(cfg.characterProgress)).get(name.toLowerCase())?.checkedRewards || [];
    },
  });
  const saveCredits = (patch) => {
    const saved = saveClientConfig(patch);
    // The page skips a reward that it still shows as credited.
    if (patch.verisiumProgressByScope || patch.guideSession !== undefined) sendToRenderer('overlay:client-config-updated', toPageConfig(saved, activeKeys || workOutHotkeys(saved)));
  };
  const noteOtherPlayers = (login) => {
    login.otherPlayers.forEach((name) => otherPlayersOfLogin.add(name));
    const patch = takeBackCredits(loadClientConfig(), login);
    if (patch) saveCredits(patch);
  };
  logWatcher.on('login-ended', (login) => {
    if (typeof craftOptimizer !== 'undefined' && craftOptimizer) craftOptimizer.setSafeZone(false);
    noteOtherPlayers(login);
    const patch = returnCredits(loadClientConfig(), login);
    if (patch) saveCredits(patch);
  });
  logWatcher.on('visits-ended', ({ player, batch, endedAt }) => {
    dispatchToRenderer('overlay:zone-changed', { player, batch, endedAt });
  });
  logWatcher.on('zone', ({ zone, initial, batch }) => {
    if (typeof craftOptimizer !== 'undefined' && craftOptimizer) {
      craftOptimizer.setSafeZone(typeof isSafeTownOrHideout === 'function' && isSafeTownOrHideout(zone, logWatcher.currentAreaId));
    }
    const cfg = loadClientConfig();
    if (logWatcher.guideSession && (!cfg.guideSession || cfg.guideLogPending)) saveCredits(guideSessionPatch());
    diagLog?.record('log', 'zone:changed', { zone, initial: Boolean(initial) });
    dispatchToRenderer('overlay:zone-changed', { zone, initial, ...(batch && { batch }), inSafeZone: isSafeTownOrHideout(zone, logWatcher.currentAreaId),
      ...(logWatcher.currentAreaId ? { hasAreaCode: true } : {}), visitOffset: logWatcher.guideVisitOffset, ...(!logWatcher.character && { visits: logWatcher.guideVisits }) });
  });
  logWatcher.on('game-language', ({ english }) => {
    const title = 'Path of Exile 2 Is Not Set to English';
    isGameInAnotherLanguage = english === false; // the log says as well when it has been English again since
    unseenToasts = unseenToasts.filter((toast) => toast.title !== title);
    if (!isGameInAnotherLanguage) return;
    diagLog?.record('log', 'game:not-english');
    tellWhenVisible({
      title,
      detail: 'PoE2 Companion can only read the English game. Price checks, trade whispers, zones and levels do not work until you choose English in the language options of the game and restart it.',
    });
  });
  const guideSessionPatch = () => {
    const { guideSession: prior, guideEdits, guideAssignment, guideLogPending } = loadClientConfig();
    // While the file is locked, keep the old queue intact. New actions are
    // tagged separately until we can tell whether this is still that login.
    if (logWatcher.waitingForLog || (guideLogPending && !logWatcher.guideSession)) return { guideSession: prior || 'waiting-for-log', guideLogPending: true };
    const guideSession = logWatcher.guideSession;
    if (guideLogPending && guideSession) guideRecovery = { from: prior, to: guideSession };
    else if (guideRecovery?.to !== guideSession) guideRecovery = null;
    const patch = { guideSession, guideLogPending: false };
    if (!guideSession) return patch;
    if (guideAssignment) patch.guideAssignment = logWatcher.matchesGuideSession(guideAssignment.session)
      ? { ...guideAssignment, session: guideSession } : null;
    if (guideEdits) {
      const same = logWatcher.matchesGuideSession(guideEdits.session);
      const actions = recoveredGuideActions(guideEdits.actions, same);
      patch.guideEdits = actions.length ? { session: guideSession, actions } : null;
    }
    return patch;
  };
  logWatcher.on('character-reset', ({ path: nextPath, reason, initial = false, otherPlayers = [], strangers = [], since = '', retiredNames = [] }) => {
    if (typeof craftOptimizer !== 'undefined' && craftOptimizer) craftOptimizer.setSafeZone(false);
    diagLog?.record('log', 'char:reset', { hasLogPath: Boolean(nextPath), reason });
    if (reason === 'path-changed') isGameInAnotherLanguage = false;
    zonesOfLatestCharacter = [];
    noteOtherPlayers({ otherPlayers, since });
    // Another log file means another installation. In every other case the player most likely goes on with
    // the same character, so it stays on screen with its build, and is credited again once the log names it.
    // If the log had named another player by mistake, the character from before this login comes back.
    const { autoCharacter, characterBefore } = loadClientConfig();
    const known = reason === 'path-changed' ? null
      : [autoCharacter, characterBefore].find((ch) => ch?.name && !otherPlayersOfLogin.has(ch.name.toLowerCase()));
    const unconfirmed = known ? { ...known, identityConfirmed: false } : null;
    const isNewLogin = ['character-select', 'path-changed', 'replaced', 'truncated'].includes(reason);
    const saved = saveClientConfig({
      ...guideSessionPatch(),
      autoCharacter: unconfirmed,
      ...(isNewLogin ? { characterBefore: null } : {}),
      // At the start of the app this can be the login of the last run. The times in the log tell.
      ...(isNewLogin && !initial ? endLogin(loadClientConfig(), strangers) : {}),
    });
    sendToRenderer('overlay:client-config-updated', toPageConfig(saved, activeKeys || workOutHotkeys(saved)));
    latestCharacterUpdate = !unconfirmed && reason === 'read-interrupted' ? { reason }
      : unconfirmed && { ...unconfirmed, identityLost: true, reason,
      ...(retiredNames.includes(unconfirmed.name.toLowerCase()) && { startedOver: true }),
      ...(!logWatcher.currentZone && (initial || reason === 'source-lost' || reason === 'character-select') && { clearZone: true }) };
    dispatchToRenderer('overlay:character-updated', latestCharacterUpdate);
  });
  function recordLevel(ch, { now = ch.at, levels, takeRetiredCredits }) {
    const cfg = loadClientConfig();
    const { startedOver, lastSeen, patch: levelPatch } = noteCharacterLevel(cfg, { ...ch, levels, takeRetiredCredits, currentLeague }, now);
    if (levelPatch.characterLevels && cfg.autoCharacter?.name?.toLowerCase() === ch.name.toLowerCase()) {
      levelPatch.autoCharacter = { ...cfg.autoCharacter, level: levelPatch.characterLevels[ch.name.toLowerCase()].level };
    }
    if (startedOver) {
      diagLog?.record('log', 'char:started-over', { level: ch.level });
      pobBridge.setAsideEarlierCharacter(ch.name, ch.level, lastSeen);
      const { guideEdits, guideAssignment } = cfg;
      const owner = ch.name.toLowerCase();
      // A completed login may be followed only by character select. Do
      // not carry the retired build's level or furthest act across that gap.
      if (cfg.autoCharacter?.name?.toLowerCase() === owner) {
        levelPatch.autoCharacter = { name: ch.name, level: ch.level, className: ch.className, identityConfirmed: false };
      }
      // Queued credits from the retired character predate this new login.
      pendingRendererEvents = pendingRendererEvents.filter(({ channel, payload }) => {
        const player = channel === 'overlay:zone-changed' ? payload?.player
          : ['overlay:quest-progress', 'overlay:verisium-event'].includes(channel) ? payload?.characterName : null;
        return player?.trim().toLowerCase() !== owner;
      });
      if (guideEdits) levelPatch.guideEdits = { ...guideEdits, actions: guideEdits.actions.filter((a) => a.onlyOwner !== owner) };
      if (guideAssignment?.owner === owner) levelPatch.guideAssignment = null;
    }
    const cfgNow = Object.keys(levelPatch).length ? saveClientConfig(levelPatch) : cfg;
    return { startedOver, cfgNow };
  }
  logWatcher.on('level-ended', recordLevel);
  logWatcher.on('character', (ch, { isNewLogin, otherPlayers, strangers, since, now, levels, zonesSinceLogin = [], resumedFrom, takeRetiredCredits, restartedEarlier }) => {
    diagLog?.record('log', 'char:updated', { hasCharacter: Boolean(ch?.name), className: ch?.className || null, level: ch?.level || null });
    otherPlayersOfLogin.clear();
    noteOtherPlayers({ otherPlayers, since });
    const { startedOver: restartedNow, cfgNow } = recordLevel(ch, { now, levels, takeRetiredCredits });
    const startedOver = restartedNow || restartedEarlier;
    const { autoCharacter, characterBefore } = cfgNow;
    const previous = autoCharacter || {};
    const isSameName = String(previous.name || '').trim().toLowerCase() === String(ch?.name || previous.name || '').trim().toLowerCase();
    latestCharacterUpdate = { ...(isSameName && !startedOver ? previous : {}), ...ch, identityConfirmed: true };
    zonesOfLatestCharacter = zonesSinceLogin;
    const isReplaced = !isSameName && previous.name && (isNewLogin || !characterBefore);
    saveCredits({
      ...guideSessionPatch(),
      autoCharacter: latestCharacterUpdate,
      ...(isReplaced ? { characterBefore: previous } : {}),
      // After a restart of the app the login may still be the same one. The times in the log tell.
      ...(startedOver ? { verisiumProgressByScope: cfgNow.verisiumProgressByScope } : {}),
      ...startCredits(cfgNow, ch.name, { strangers, since, now, isNewLogin: isNewLogin && !ch.initial }),
    });
    // A guided import that is waiting for the player's Copy is meant for the character they are playing.
    pobBridge.currentCharacterHint = latestCharacterUpdate.name;
    dispatchToRenderer('overlay:character-updated', { ...latestCharacterUpdate, zonesSinceLogin, resumedFrom, clearZone: Boolean(ch.initial && !logWatcher.currentZone && !zonesSinceLogin.length), ...(isNewLogin && !ch.initial ? { newLogin: true } : {}), ...(startedOver ? { startedOver: true } : {}) });
  });
  logWatcher.on('whisper', (whisper) => {
    diagLog?.record('log', 'whisper:received', { isTrade: Boolean(whisper?.isTrade) });
    dispatchToRenderer('overlay:whisper', whisper);
  });
  logWatcher.on('verisium', (ev) => {
    diagLog?.record('log', 'verisium:detected', { id: ev?.id, status: ev?.status, zone: ev?.zone });
    dispatchToRenderer('overlay:verisium-event', ev);
  });
  logWatcher.on('startup-book', (ev) => dispatchToRenderer('overlay:quest-progress', { ...ev, initial: true }));
  logWatcher.on('quest-progress', (ev) => {
    diagLog?.record('log', 'quest:progress', { kind: ev?.kind, zone: ev?.completedZone || ev?.zone, rewardId: ev?.rewardId || null });
    dispatchToRenderer('overlay:quest-progress', ev);
  });
  logWatcher.on('trade-action', (action) => {
    diagLog?.record('log', 'trade:action-detected');
    const cur = loadClientConfig();
    if (cur.autoCloseTradePopup !== false) {
      tradeBrowser.handleTradeActionDetected({ autoClose: true, action }).catch(() => {});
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
    const { cfg, keys } = syncHotkeys(loadClientConfig());
    return toPageConfig(cfg, keys);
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
      if (readClientConfig().isUnread) {
        throw new Error('PoE2 Companion cannot read its settings right now, because another program is using the file overlay-config.json. Close programs that may use it, such as a backup or sync program, then try again.');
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

// Both disk recovery and delayed renderer saves cross the same boundary.
// Keep only actions from the outage when the recovered login is different.
function recoveredGuideActions(actions, same) {
  return actions.flatMap(({ waiting, moves, ...action }) => {
    if (!moves) return same || waiting ? [action] : [];
    const kept = moves.filter((move) => same || move.waiting).map(({ waiting, ...move }) => {
      if (!same) {
        delete move.checkedRewards;
        delete move.visitOffset;
        delete move.afterKnownVisit;
        delete move.settledOffsets;
        delete move.rewards;
      }
      return move;
    });
    return kept.length ? [{ ...action, moves: kept }] : [];
  });
}

function registerAcceptedRuntimeIpc() {
  let craftViewRequest = null;
  const trustedCraft = event => Boolean(acceptedServicesStarted && !shutdownInProgress && mainWindow &&
    !mainWindow.isDestroyed() && event?.sender === mainWindow.webContents &&
    event.senderFrame && event.senderFrame === mainWindow.webContents.mainFrame &&
    event.senderFrame.url === require('node:url').pathToFileURL(path.join(__dirname,'renderer','index.html')).href);
  const { createTradeAdviserService, registerTradeAdviserIpc } = require('./exchange/trade-adviser-service');
  registerTradeAdviserIpc({
    ipcMain,
    isTrusted: trustedCraft,
    getService: () => (tradeAdviserService ||= createTradeAdviserService({
      userData: app.getPath('userData'),
      networkAllowed: () => !shutdownInProgress && !!craftMarketAccess && !craftMarketAccess.blocked(),
    })),
  });
  craftOptimizer = new (require('./craft/craft-optimizer-host').CraftOptimizerHost)({
    userData: app.getPath('userData'),
    getSlim: () => loadClientConfig().slimMode === true,
    onProgress: payload => {
      if (craftViewRequest && mainWindow && !mainWindow.isDestroyed())
        sendToRenderer('craft:progress-v2', { ...payload, clientRequestId:craftViewRequest });
    },
  });
  const initCraftRoutes = () => {
    const draftItems = () => require('../hub/craft-data/craft-pack.json');
    const craftingPage = (rows, page = 0) => {
      const offset = Math.max(0, Math.min(Math.ceil(rows.length / 8) - 1, Number.isSafeInteger(page) ? page : 0));
      return { ok:true, page:offset, pages:Math.max(1, Math.ceil(rows.length / 8)), rows:rows.slice(offset * 8, offset * 8 + 8) };
    };
    const listCraftBases = (input = {}) => {
      const pack = draftItems();
      const all = Object.entries(pack.bases).map(([id,base]) => ({ id,name:base.name,itemClass:base.cls,pool:base.pool,
        itemLevel:base.level,limits:[base.prefixes,base.suffixes] }));
      if (input.mode === 'classes') return { ok:true, rows:[...new Set(all.map(b=>b.itemClass))].sort() };
      const className = typeof input.itemClass === 'string' ? input.itemClass.slice(0,80) : '';
      if (input.mode === 'kinds') {
        const group = new Map();
        for (const row of all.filter(b=>b.itemClass===className).sort((a,b)=>a.itemLevel-b.itemLevel||a.name.localeCompare(b.name))) {
          const existing=group.get(row.pool);
          if(existing)existing.count++;
          else group.set(row.pool,{...row,count:1});
        }
        return craftingPage([...group.values()],input.page);
      }
      if (input.mode === 'bases') return craftingPage(all.filter(row=>row.itemClass===className&&row.pool===input.pool)
        .sort((a,b)=>a.itemLevel-b.itemLevel||a.name.localeCompare(b.name)),input.page);
      if (input.mode !== 'goals' || typeof input.baseId !== 'string' || !Object.hasOwn(pack.bases,input.baseId)) return {ok:false,code:'INPUT'};
      const base=pack.bases[input.baseId];
      const query=typeof input.query==='string'?input.query.trim().toLowerCase().slice(0,80):'';
      const families=new Map();
      const ordinarySet=new Set(pack.pools[base.pool]||[]);
      const goalIds=new Set(ordinarySet);
      for (const entry of (pack.revealResults?.[base.pool]||[])) if (entry?.id) goalIds.add(entry.id);
      for (const listIds of Object.values(pack.bloodforgedResults?.[base.pool]||{})) for (const id of listIds||[]) goalIds.add(id);
      const { FLOOR_DATA } = require('./craft/craft-rules');
      const clsKey = String(base.cls || '').toLowerCase();
      for (const spec of Object.values(pack.materialResults ?? FLOOR_DATA.materialResults ?? {})) {
        const mId = spec?.byPool?.[base.pool];
        if (typeof mId === 'string') goalIds.add(mId);
      }
      for (const spec of Object.values(pack.materialClassRules ?? FLOOR_DATA.materialClassRules ?? {})) {
        if (!spec?.byClass || typeof spec.byClass !== 'object') continue;
        for (const [cls, mId] of Object.entries(spec.byClass)) {
          if (String(cls).toLowerCase() === clsKey && typeof mId === 'string') goalIds.add(mId);
        }
      }
      for (const id of goalIds) {
        const row=pack.mods[id];
        if (!row || !['prefix','suffix'].includes(row.side) || !row.lines?.length) continue;
        const level=Number(row.level), roll=row.rolls?.[0];
        const shown=require('./craft/craft-input').displayedBounds(row.lines[0])[0]?.[0];
        const clean = line => line.replace(/\[([^\]]+)\]/g,'$1').trim().slice(0,160);
        const label=clean(row.lines[0]).replace(/\([-+\d.]+-[-+\d.]+\)|[-+]?\d+(?:\.\d+)?/g,'').replace(/[+%]/g,'').trim() || row.name;
        const isOrdinary = ordinarySet.has(id);
        const signature = isOrdinary ? (row.side+'|'+row.family) : (row.side+'|'+(row.from||'special')+'|'+id);
        const group=families.get(signature)||{ id:row.family,side:row.side,label,
          ...(isOrdinary?{source:'roll'}:{source:row.from||'special',modIds:[id]}),rows:[] };
        group.rows.push({ id, level, value:Number.isFinite(shown)?shown:(Array.isArray(roll)&&roll.length?Math.min(...roll):null), text:clean(row.lines[0]) });
        families.set(signature,group);
      }
      const sorted=[...families.values()].filter(row=>!query||row.label.toLowerCase().includes(query))
        .sort((a,b)=>a.label.localeCompare(b.label));
      return craftingPage(sorted.map(row=>({...row,rows:row.rows.sort((a,b)=>a.level-b.level).slice(0,32)})),input.page);
    };
    const readCraftPaste = rawText => {
      const pack=draftItems();
      if (typeof rawText !== 'string' || !rawText.trim()) return {ok:false,code:'NO_ITEM'};
      if (rawText.length>16000 || !isLikelyPoeItem(rawText)) return {ok:false,code:'SHORT_TEXT'};
      const parsed = require('../hub/item-parser').parsePoe2Item(rawText,{craftDetails:true});
      if (!parsed) return {ok:false,code:'SHORT_TEXT'};
      if (parsed.unmodifiable===true||parsed.corrupted||parsed.sanctified||parsed.mirrored||parsed.rarity==='Unique') return {ok:false,code:'LOCKED_ITEM'};
      if (parsed.isShortFormat) return {ok:false,code:'SHORT_TEXT'};
      if (parsed.unidentified) return {ok:false,code:'UNIDENTIFIED'};
      const key=require('./craft/craft-rules').key;
      const bases=Object.entries(pack.bases).filter(([,base])=>key(base.name)===key(parsed.baseType)&&key(base.cls)===key(parsed.itemClass));
      if (!bases.length || !Number.isSafeInteger(parsed.itemLevel)) return {ok:false,code:'BASE_NOT_FOUND'};
      const shared=bases[0][1];
      if (bases.some(([,b])=>b.pool!==shared.pool||b.prefixes!==shared.prefixes||b.suffixes!==shared.suffixes))
        return {ok:false,code:'BASE_NOT_FOUND'};
      const matching=bases.filter(([,b])=>b.level<=parsed.itemLevel)
        .sort(([a,x],[b,y])=>x.level-y.level||(a<b?-1:a>b?1:0))[0];
      if (!matching) return {ok:false,code:'BASE_NOT_FOUND'};
      const [baseId,base]=matching;
      try {
        const item=require('./craft/craft-input').pastedItem(rawText,baseId,base.pool,pack);
        const groups=new Map();
        for(const row of parsed.mods||[])if(!row.rune&&row.affix&&Number.isInteger(row.craftGroup)){
          const part=groups.get(row.craftGroup)||[];
          part.push(row.text);groups.set(row.craftGroup,part);
        }
        const labels=[...groups.values()].map(v=>v.join(' / ').slice(0,200));
        const observed=item.mods.map((row,index)=>{
          const data=row.id&&Object.hasOwn(pack.mods,row.id)?pack.mods[row.id]:null;
          return { id:row.id||'', side:row.side, from:data?.from||'roll', locked:row.fractured===true, hidden:row.unrevealed===true, mark:row.mark||null,
            group:data?.family||null, level:data?.level||null, label:labels[index]||data?.lines?.[0]||'Hidden stat' };
        });
        return {ok:true,item:{baseId,pool:base.pool,name:base.name,itemClass:base.cls,itemLevel:parsed.itemLevel,
          rarity:parsed.rarity,limits:item.limits,observed,ownerKey:observed.filter(m=>m.locked).map(m=>m.side+'|'+m.id+'|'+m.label).sort().join(';')}};
      } catch { return {ok:false,code:'UNKNOWN_STAT'}; }
    };
    const craftExchange = require('../hub/ggg-exchange-history').createExchangeHistory();
    let ratesInFlight = false;
    const craftRates = async (input = {}) => {
      if (input.manualAction !== true) return { ok:false, code:'INPUT' };
      const access=craftMarketAccess;
      if (!access || access.blocked()) return { ok:false, code:'BROWSER_ONLY' };
      const league=access.league();
      if (typeof league!=='string' || !league || league.length>90 || input.league!==league) return {ok:false,code:'INPUT'};
      if(ratesInFlight) return {ok:false,code:'BUSY'};
      ratesInFlight=true;
      try {
        if (access!==craftMarketAccess || access.blocked()) return {ok:false,code:'BROWSER_ONLY'};
        // Official hourly public digest only: no auth data, browser lookups, retries, or fallback vendor.
        const result=await craftExchange.getCraftingRates(league,{forceRefresh:false});
        if (access!==craftMarketAccess || access.blocked() || access.league()!==league || shutdownInProgress) return {ok:false,code:'BROWSER_ONLY'};
        const rows=result.rates.filter(r=>r.source==='ggg'&&r.exaltedConversionVerified===true &&
          Number.isSafeInteger(r.hour)&&Date.now()/1000-r.hour<=48*3600 && typeof r.name==='string' &&
          r.name.length<=110&&Number.isFinite(r.buyEstimateEx)&&r.buyEstimateEx>0).slice(0,300);
        if (!Number.isSafeInteger(result.hour)||!rows.length)return {ok:false,code:'NO_PRICE'};
        const quotes=Object.fromEntries(rows.map(r=>[r.name,{
          buy:r.buyEstimateEx,
          sell:Number.isFinite(r.sellEstimateEx)&&r.sellEstimateEx>=0?r.sellEstimateEx:null,
          high:Number.isFinite(r.high)?r.high:null,
          units:Number.isFinite(r.units)?r.units:null,
          ...(Number.isSafeInteger(r.hour)?{hour:r.hour}:{}),
          stale:r.stale===true,
          thin:r.thin===true,
          trend:typeof r.trend==='string'?r.trend:null,
        }]));
        return {ok:true,league,source:'GGG Currency Exchange',hour:result.hour,quotes,
          partial:result.possiblyTruncated===true,usingLastKnown:result.usingLastKnown===true};
      } catch (error) {
        return {ok:false, code:error?.status===429?'RATE_LIMITED':'OFFLINE',
          ...(Number.isFinite(error?.retryAfterMs)?{ retryAfterMs:error.retryAfterMs }:{})};
      } finally {ratesInFlight=false;}
    };
    const craftCalls = {
      'catalog-v2':listCraftBases,
      'paste-v2': input=>readCraftPaste(input?.rawText),
      'rates-v2': craftRates,
      'gold-v2': input=>({ok:true,...require('../hub/ggg-exchange-history').estimateCraftingGold(input?.items)}),
      'levels-v2': input=>{
        const rows=(Array.isArray(input?.rows)?input.rows:[]).slice(0,8).filter(r=>Number.isSafeInteger(r?.itemLevel)&&
          r.itemLevel>0&&r.itemLevel<=100&&Number.isFinite(r.basePrice)&&r.basePrice>=0&&r.basePrice<=1e9&&
          Number.isFinite(r.craftCost)&&r.craftCost>=0&&r.craftCost<=1e9);
        return {ok:true,rows:require('./craft/craft-variants').itemLevelOptions(rows)};
      },
      'modifiers-link-v2': async input=>{
        if(input?.manualAction!==true)return {ok:false};
        const url=require('./craft/craft-weights').buildModifiersCalcLink(input.itemClass);
        if(!url)return {ok:false};
        const target=new URL(url);
        if(target.origin!=='https://poe2db.tw'||!/^\/us\/[A-Za-z0-9_]+$/.test(target.pathname)||
          target.search||target.hash!=='#ModifiersCalc'||target.username||target.password)return {ok:false};
        await openExternalWithOverlayYield(target.href);return {ok:true};
      },
      openCraftOfExile: async input=>{
        if(input?.manualAction!==true||typeof input.rawText!=='string'||input.rawText.length>8000)return {ok:false};
        const raw=normalizeRawPoeItemText(input.rawText);
        if(!raw||/https?:\/\/|@|^\s*(?:Note|Account|Password|Token|Session)\s*:/mi.test(raw) ||
          (raw.match(/^Item Class:/gmi)||[]).length!==1 || (raw.match(/^Rarity:/gmi)||[]).length!==1 ||
          !readCraftPaste(raw).ok)return {ok:false};
        const url=require('./craft/craft-weights').buildCraftOfExileLink(raw,{includeItemText:true});
        if(!url)return {ok:false};
        const target=new URL(url);
        if(target.origin!=='https://beta.craftofexile.com'||target.pathname!=='/'||target.hash||target.username||target.password||
          String([...target.searchParams.keys()].sort())!=='eimport,game'||target.searchParams.get('game')!=='poe2'||
          target.searchParams.get('eimport')!==raw)return {ok:false};
        await openExternalWithOverlayYield(target.href);return {ok:true,manualPaste:false};
      },
      'plan-v2': input=>{
        craftViewRequest=typeof input?.clientRequestId==='string'&&/^craft-\d{1,15}$/.test(input.clientRequestId)?input.clientRequestId:null;
        if(!craftViewRequest||input?.manualAction!==true)return {ok:false,code:'INPUT'};
        craftOptimizer.setSafeZone(Boolean(logWatcher?.currentZone&&isSafeTownOrHideout(logWatcher.currentZone,logWatcher.currentAreaId)));
        return craftOptimizer.plan(input);
      },
      'step-v2': input=>craftOptimizer.step(input),
      'variant-v2': input=>craftOptimizer.variant(input),
      'cancel-v2': ()=>{craftViewRequest=null;return craftOptimizer.cancel();},
      'weights-get': ()=>craftOptimizer.weightsGet(),
      'weights-set': input=>craftOptimizer.weightsSet(input),
    };
    for(const [name,handler] of Object.entries(craftCalls)){
      ipcMain.handle('craft:'+name, async (event,input)=>{
        if(!trustedCraft(event))return {ok:false,code:'INPUT'};
        try{return await handler(input||{});}
        catch{return {ok:false,code:'UNAVAILABLE'};}
      });
    }
  };
  initCraftRoutes();
  ipcMain.on('overlay:renderer-ready', () => {
    if (rendererReady || !acceptedServicesStarted) return;
    rendererReady = true;
    reportedHotkeyProblems = '';
    const cfg = loadClientConfig();
    sendToRenderer('overlay:character-updated', latestCharacterUpdate && { ...latestCharacterUpdate, zonesSinceLogin: zonesOfLatestCharacter });
    if (logWatcher?.currentZone) {
      sendToRenderer('overlay:zone-changed', { zone: logWatcher.currentZone, initial: false, inSafeZone: isSafeTownOrHideout(logWatcher.currentZone, logWatcher.currentAreaId),
        ...(logWatcher.currentAreaId ? { hasAreaCode: true } : {}), visitOffset: logWatcher.guideVisitOffset, ...(!logWatcher.character && { visits: logWatcher.guideVisits }) });
    }
    const queued = pendingRendererEvents.splice(0, pendingRendererEvents.length);
    const hasPendingUiOpen = queued.some((ev) => /^overlay:open-/.test(ev.channel));
    for (const ev of queued) {
      // Initial character & zone state were just sent synchronously above; skip redundant queued zone/char snapshots
      if (ev.channel === 'overlay:character-updated' || (ev.channel === 'overlay:zone-changed' && !ev.payload?.player)) continue;
      sendToRenderer(ev.channel, ev.payload);
    }
    if (legalAcceptedThisLaunch || (!hasPendingUiOpen && !cfg.hasSeenTutorial && !launchedInAutostart)) {
      // Renderer opens #tutorial-shell FIRST and then calls api.setInteractive(true)
      sendToRenderer('overlay:open-tutorial');
      legalAcceptedThisLaunch = false;
    }
    registerPrimaryHotkeys(cfg);
    if (!focusPollTimer) armFocusPoll(cfg);
  });
  ipcMain.on('overlay:set-interactive', (event, interactive, dismissToGame) => setOverlayInteractive(interactive, dismissToGame === true && trustedCraft(event)));
  ipcMain.handle('overlay:backdrop-click', (event, point) => trustedCraft(event) ? dismissOverlayBackdrop(point) : { ok: false });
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
    ...Object.keys(cfg.characterLevels || {}),
    ...Object.keys(cfg.creditsTaken || {}),
    ...(cfg.archivedProgress || []).map(({ name }) => name),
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
        currentLoginOnly: opts?.currentLoginOnly === true,
        historyFor: typeof opts?.historyFor === 'string' ? opts.historyFor : null,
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
  ipcMain.handle('verisium:merge', (_e, { scopeKey = 'default|all', incoming = {}, session } = {}) => {
    const curCfg = loadClientConfig();
    // A Tome belongs to the player even if the log corrects a party name
    // after OCR has already finished. Keep the same undo data as a pending scan.
    if (session && session === logWatcher?.guideSession && logWatcher.character
        && Object.values(incoming).some((record) => record?.source === 'tome-ocr')) {
      const name = logWatcher.character.name;
      const key = scopeKey.split('|')[0] + '|' + getVerisiumScopeKey('', name).split('|')[1];
      const assignment = assignGuideEdits(curCfg, { session, actions: [{ scopeKey: key, incoming }] }, name, null, session);
      const saved = saveClientConfig({ ...assignment, guideEdits: curCfg.guideEdits });
      return { ok: true, scopeKey: key, progress: readVerisiumScope(saved, key), clientConfig: saved };
    }
    const safeKey = String(scopeKey || getVerisiumScopeKey()).slice(0, 96);
    const isOtherPlayers = [...otherPlayersOfLogin].some((name) => isVerisiumScopeOf(safeKey, name));
    const merged = mergeVerisiumMaps(readVerisiumScope(curCfg, safeKey), isOtherPlayers ? withoutLogRecords(incoming) : incoming);
    const saved = saveClientConfig({ verisiumProgressByScope: { ...curCfg.verisiumProgressByScope, [safeKey]: merged } });
    return { ok: true, scopeKey: safeKey, progress: merged, clientConfig: saved };
  });
  function applyProgressPatch(prev, patch) {
    // In the order of the latest visit, which tells the guide in which branch of an act the player is.
    const visitedMap = new Map();
    for (const z of [prev.visitedZones, patch.addVisitedZones, patch.visitedZones].filter(Array.isArray).flat()) {
      const s = String(z || '').trim();
      visitedMap.delete(s.toLowerCase());
      if (s) visitedMap.set(s.toLowerCase(), s);
    }

    const checkedSet = new Set(Array.isArray(prev.checkedRewards) ? prev.checkedRewards : []);
    const uncheckedSet = new Set(Array.isArray(prev.uncheckedRewards) ? prev.uncheckedRewards : []);
    const corrections = { ...prev.pickupCorrections };
    const sources = { ...(prev.rewardSources && typeof prev.rewardSources === 'object' ? prev.rewardSources : {}) };

    // Explicit manual toggle (always wins)
    if (patch.manualToggle && patch.manualToggle.rewardId) {
      const rid = String(patch.manualToggle.rewardId);
      if (patch.manualToggle.checked) {
        checkedSet.add(rid);
        uncheckedSet.delete(rid);
        delete corrections[rid];
        sources[rid] = 'manual';
      } else {
        checkedSet.delete(rid);
        uncheckedSet.add(rid);
        if (rid.startsWith('pickup_')) corrections[rid] = patch.manualToggle.boundary || null;
        delete sources[rid];
      }
    }

    // Only fresh evidence for this branch can supersede an earlier correction.
    for (const id of patch.restorePickups || []) uncheckedSet.add(id);
    for (const id of patch.confirmedPickups || []) {
      const click = corrections[id];
      // During an outage there was no byte position to sample. Only a
      // demonstrably later replayed line or a live append can reverse it.
      if (click?.at && patch.logTime != null && patch.logTime <= click.at) continue;
      if (click && (patch.logSession === click.session || (click.streamId && patch.streamId === click.streamId)) && patch.logOffset <= click.offset) continue;
      if (uncheckedSet.delete(id) && patch.guideMove) corrections[id] ??= null;
      if (patch.logOffset != null) delete corrections[id];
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

    // Record the state at arrival. A later boss kill cannot turn an earlier
    // peaceful visit into evidence that the hand-in happened.
    const route = nextEntry.visitedZones;
    const arrival = route.indexOf('Arastas');
    // Dialogue patches repeat the entire visit history. Only count a delayed
    // boss line when the log places the arrival after that line.
    const arrivedLater = patch.arrivedLater || (patch.logOffset != null && patch.logSession === logWatcher?.guideSession
      && logWatcher.guideVisits.some(visit => visit.zone === 'Arastas' && visit.offset > patch.logOffset));
    const visiting = !patch.completedDialogueZones && !patch.guideMove
      && (patch.visitedZones?.includes('Arastas') || patch.addVisitedZones?.includes('Arastas'));
    const islands = [['Volcanic Warrens', 'isle_of_kin'], ['Solitary Confinement', 'abandoned_prison'], ['Shrike Island', 'shrike_island']];
    const isPiece = id => id?.startsWith('pickup_weapon_piece_');
    const changedPiece = isPiece(patch.manualToggle?.rewardId) || patch.confirmedPickups?.some(isPiece);
    const confirmedHere = changedPiece && patch.logOffset == null && route.at(-1) === 'Arastas';
    if ((changedPiece || patch.restorePickups?.some(isPiece)) && [...uncheckedSet].some(isPiece)) {
      if (prev.arrivedAfterIslands) nextEntry.arrivalBeforeCorrection = true;
      nextEntry.arrivedAfterIslands = false;
    } else if (changedPiece && prev.arrivalBeforeCorrection && (patch.manualToggle?.checked || patch.guideMove)) {
      nextEntry.arrivedAfterIslands = true;
    } else if (!prev.arrivedAfterIslands && arrival >= 0 && (visiting || arrivedLater || confirmedHere)) {
      nextEntry.arrivedAfterIslands = islands.every(([name, suffix]) => {
        const id = 'pickup_weapon_piece_' + suffix;
        return (arrivedLater || route.indexOf(name) < arrival) && !uncheckedSet.has(id)
          && (completedDialogueZones.has(name) || checkedSet.has(id)
          || (patch.stepsMarkedDone || prev.stepsMarkedDone)?.includes(name));
      });
    }
    // Revisiting the corrected island can mean a new pickup. Travel to
    // another island says nothing about an established hand-in.
    const visits = !patch.guideMove && !patch.completedDialogueZones ? patch.addVisitedZones || patch.visitedZones : null;
    const revisited = ([name, suffix]) => {
      const id = 'pickup_weapon_piece_' + suffix;
      if (!visits?.includes(name) || !uncheckedSet.has(id)) return false;
      const click = corrections[id];
      if (!click) return true;
      return logWatcher.guideVisits.some(visit => {
        if (visit.zone !== name) return false;
        if (click.at) return visit.at > click.at;
        const same = logWatcher.matchesGuideSession(click.session) || (click.streamId && click.streamId === logWatcher.streamId);
        return !same || visit.offset > click.offset;
      });
    };
    if (nextEntry.arrivedAfterIslands || islands.some(revisited)) {
      delete nextEntry.arrivalBeforeCorrection;
    }
    const pickup = patch.manualToggle?.rewardId;
    const pieces = new Set(prev.pieceOrder || []);
    for (const id of [pickup, ...(patch.confirmedPickups || [])]) {
      if (!id?.startsWith('pickup_weapon_piece_')) continue;
      pieces.delete(id);
      if (!uncheckedSet.has(id)) pieces.add(id);
    }
    if (pieces.size || prev.pieceOrder) nextEntry.pieceOrder = [...pieces];
    if (Object.keys(corrections).length) nextEntry.pickupCorrections = corrections;
    else delete nextEntry.pickupCorrections;
    if (patch.stepsMarkedDone && (patch.detours || patch.optionalDetour || prev.optionalDetour || prev.detours)) {
      const detours = { ...prev.detours };
      if (prev.optionalDetour) detours[prev.optionalDetour] = prev.detourOrder;
      Object.assign(detours, patch.detours);
      if (patch.optionalDetour) detours[patch.optionalDetour] = prev.manualStepOrder;
      nextEntry.detours = Object.fromEntries(Object.entries(detours).filter(([name]) => patch.stepsMarkedDone.includes(name)));
      delete nextEntry.optionalDetour;
      delete nextEntry.detourOrder;
    }
    if (typeof patch.questProgressOrder === 'number') {
      nextEntry.questProgressOrder = patch.allowQuestRewind
        ? patch.questProgressOrder
        : Math.max(Number(prev.questProgressOrder || 0), patch.questProgressOrder);
    }
    if (patch.manualStepOrder !== undefined) {
      nextEntry.manualStepOrder = patch.manualStepOrder;
    }
    if (Array.isArray(patch.stepsMarkedDone)) {
      const marks = patch.stepsMarkedDone.filter((name) => typeof name === 'string' && name.trim());
      nextEntry.stepsMarkedDone = patch.mergeStepsMarkedDone && Array.isArray(prev.stepsMarkedDone)
        ? [...new Set([...prev.stepsMarkedDone, ...marks])] : marks;
    }

    return nextEntry;
  }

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

    if (patch.manualToggle && !patch.manualToggle.checked) patch.manualToggle.boundary ??= logClickBoundary();
    const session = logWatcher?.guideSession;
    const action = patch.guideMove ? { moves: [patch.guideMove], patch } : { patch };
    const assignment = session && (patch.manualToggle || patch.guideMove)
      && assignGuideEdits(curCfg, { session, actions: [action] }, safeKey, patch, session);
    const nextEntry = assignment?.characterProgress?.[safeKey] || applyProgressPatch(prev, patch);
    const saved = saveClientConfig(assignment ? { ...assignment, guideEdits: curCfg.guideEdits }
      : { characterProgress: { [safeKey]: nextEntry } });
    return { ok: true, charKey: safeKey, entry: nextEntry, clientConfig: saved };
  });
  function toggleRecord(cur, entryId, checked, reset) {
    const field = entryId === 'v_a4_vault' && (cur[entryId]?.status === 'expedition' ? cur[entryId] : cur[entryId]?.expedition);
    if (field && !checked) {
      cur[entryId] = field;
    } else if (reset || checked === null) {
      delete cur[entryId];
    } else {
      cur[entryId] = checked
        ? { ...(field && { expedition: field }), status: 'manual', source: 'user', evidence: 'Marked unlocked by you', updatedAt: new Date().toISOString() }
        : { status: 'manual_off', source: 'user', evidence: "Unchecked by you (won't auto-recheck)", updatedAt: new Date().toISOString() };
    }
  }

  // Capture bytes already written when the player clicks, independently
  // of how far the asynchronous poll or the settings save has got.
  ipcMain.handle('guide:click-offset', () => logClickBoundary()?.offset ?? null);
  // Assign the entire queue and its undo information in one settings write.
  // A second level-up or an old renderer cannot apply the same relative move twice.
  ipcMain.handle('guide:claim-edits', (_e, { session, name, questPatches, actionIds }) => {
    const cfg = loadClientConfig();
    const edits = cfg.guideEdits;
    if (!edits || edits.session !== session || session !== logWatcher.guideSession
        || name.toLowerCase() !== logWatcher.character?.name.toLowerCase()) return cfg;
    // Never apply relative moves to a different snapshot. Recalculate the
    // whole queue against the saved baseline if a newer click overtook IPC.
    const ids = edits.actions.map(action => action.moves ? action.moves.map(move => move.id) : action.id || null);
    if (JSON.stringify(ids) !== JSON.stringify(actionIds)
        || questPatches.length !== edits.actions.reduce((count, action) => count + (action.moves?.length || 0), 0)) {
      return { retryGuideClaim: true, clientConfig: toPageConfig(cfg, activeKeys || workOutHotkeys(cfg)) };
    }
    const assignment = assignGuideEdits(cfg, cfg.guideEdits, name, questPatches, session);
    return assignment ? saveClientConfig(assignment) : cfg;
  });

  function assignGuideEdits(cfg, edits, name, questPatch, session) {
    const owner = String(name).trim().toLowerCase();
    if (!edits || edits.session !== session || session !== logWatcher.guideSession
        || owner !== logWatcher.character?.name.toLowerCase()) return null;
    const previous = cfg.guideAssignment?.session === session && cfg.guideAssignment.owner === owner ? cfg.guideAssignment : null;
    const scopes = { ...cfg.verisiumProgressByScope };
    let progress = cfg.characterProgress[owner];
    const before = previous?.before || { progress: progress || null, scopes: {} };
    let moveIndex = 0;
    for (const action of edits.actions) {
      if (action.moves) {
        for (const guideMove of action.moves) {
          const patch = Array.isArray(questPatch) ? questPatch[moveIndex++] : questPatch;
          progress = applyProgressPatch(progress || {}, { ...patch, guideMove });
        }
        continue;
      }
      if (action.patch) {
        progress = applyProgressPatch(progress || {}, action.patch);
        continue;
      }
      const scope = action.scopeKey.split('|')[0] + '|' + getVerisiumScopeKey('', owner).split('|')[1];
      if (action.onlyOwner && (action.onlyOwner !== owner || action.historyLevel > logWatcher.character.level)) continue;
      const records = readVerisiumScope({ ...cfg, verisiumProgressByScope: scopes }, scope);
      before.scopes[scope] ||= {};
      for (const id of action.incoming ? Object.keys(action.incoming) : [action.entryId]) {
        if (!Object.hasOwn(before.scopes[scope], id)) before.scopes[scope][id] = records[id] || null;
      }
      if (action.incoming) scopes[scope] = mergeVerisiumMaps(records, action.incoming);
      else {
        if (!action.reset || records[action.entryId]?.status === 'manual_off') {
          toggleRecord(records, action.entryId, action.checked, action.reset);
        }
        scopes[scope] = records;
      }
    }
    return {
      guideEdits: null,
      guideAssignment: { session, owner, before, actions: [...(previous?.actions || []), ...edits.actions] },
      ...(progress && { characterProgress: { [owner]: progress } }),
      verisiumProgressByScope: scopes,
    };
  }
  ipcMain.handle('verisium:toggle', (_e, { scopeKey = 'default|all', entryId = '', checked = false, reset = false } = {}) => {
    if (!entryId) return { ok: false, error: 'Missing entryId' };
    const curCfg = loadClientConfig();
    const safeKey = String(scopeKey || getVerisiumScopeKey()).slice(0, 96);
    const session = logWatcher?.guideSession;
    const owner = logWatcher?.character?.name;
    if (owner && session && isVerisiumScopeOf(safeKey, owner)) {
      const actions = [{ scopeKey: safeKey, entryId, checked, reset }];
      const assignment = assignGuideEdits(curCfg, { session, actions }, owner, null, session);
      const saved = saveClientConfig({ ...assignment, guideEdits: curCfg.guideEdits });
      return { ok: true, scopeKey: safeKey, progress: readVerisiumScope(saved, safeKey), clientConfig: saved };
    }
    const cur = readVerisiumScope(curCfg, safeKey);
    toggleRecord(cur, entryId, checked, reset);
    const saved = saveClientConfig({ verisiumProgressByScope: { ...curCfg.verisiumProgressByScope, [safeKey]: cur } });
    diagLog?.record('main', 'verisium:toggle', { entryId, checked: reset ? 'reset' : checked });
    return { ok: true, scopeKey: safeKey, progress: cur, clientConfig: saved };
  });
  ipcMain.handle('overlay:get-local-api-token', () => localApiToken);
  /** Lets the player snip a part of the screen and reads the text in it: { ok, text } or the reason why not. */
  const readTextOfSnip = async (name, timeoutMs) => {
    const snip = await captureScreenSnipFromUser();
    if (!snip.ok || !snip.dataUrl) return { ...snip, ok: false };
    const tmpPath = path.join(os.tmpdir(), `poe2_${name}_snip_${Date.now()}.jpg`);
    fs.writeFileSync(tmpPath, Buffer.from(snip.dataUrl.replace(/^data:[^,]*;base64,/i, ''), 'base64'));
    try {
      const { text, unavailable } = await winInput.readImageText(tmpPath, timeoutMs);
      if (!unavailable) return { ok: true, text: text || '' };
      diagLog?.record('main', 'ocr:unavailable', { name });
      return {
        ok: false,
        ocrUnavailable: true,
        error: 'Windows cannot read text in pictures on this PC, so scanning does not work. Open the Windows settings, go to Time & language, then Language & region, and add English (United States) with its optional text recognition feature. Then restart PoE2 Companion.',
      };
    } finally {
      try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    }
  };
  ipcMain.handle('verisium:scan-tome-ocr', async () => {
    const read = await readTextOfSnip('tome', 3000);
    if (!read.ok) return read;
    const matched = matchRuneshapeTomeOcr(read.text);
    diagLog?.record('main', 'verisium:scan-tome-ocr', { matchedCount: matched.matched.length, undiscoveredCount: matched.undiscoveredCount, lineCount: matched.lineCount });
    return { ...matched, rawTextPreview: read.text.slice(0, 400) };
  });
  ipcMain.handle('overlay:get-local-api-url', () => localApiUrl);
  ipcMain.handle('overlay:open-external', (event, url) => {
    if (trustedCraft(event) && typeof url === 'string' && /^https?:\/\//i.test(url)) return openExternalWithOverlayYield(url);
    return false;
  });
  ipcMain.handle('overlay:install-public-update', (_e, version) => releaseInstaller.updateFromSettings(version));
  ipcMain.handle('overlay:revert-public-release', () => releaseInstaller.revertFromSettings());
  ipcMain.handle('overlay:open-trade-url', async (_e, url) => {
    const cur = loadClientConfig();
    const pref = cur.tradeBrowser || 'system';
    suppressBlurCloseUntil = Date.now() + 2500;
    const generation = focusCheckGen;
    const startBlur = overlayBlurGen;
    const startFocus = overlayFocusGen;
    let logBoundary;
    try { logBoundary = logWatcher?.markTradeBoundary(); } catch { /* log unavailable */ }
    const res = await tradeBrowser.openTradeUrl(url, { preference: pref, bounds: overlayArea, logBoundary });
    const refocusedDuringLaunch = overlayFocusGen !== startFocus || (overlayBlurGen !== startBlur && mainWindow?.isFocused?.());
    if (generation === focusCheckGen && !refocusedDuringLaunch && modalOrEditInteractive && !externalSnipActive && !snipInProgress && res?.ok && res.mode !== 'in-overlay' && mainWindow && !mainWindow.isDestroyed()) {
      externalTradeHandoff = true;
      externalTradeSawOtherApp = false;
      externalLaunchAt = Date.now();
      suppressBlurCloseUntil = Date.now() + 2500;
      keepModalForOtherApp();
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
  ipcMain.handle('overlay:copy-clipboard', (_e, text) => {
    pobBridge.noteOwnClipboardText(text);
    return clipboardIo.writeText(text);
  });
  ipcMain.handle('overlay:allow-screen-capture', async () => {
    const { ok, code } = await confirmScreenCaptureNotice();
    if (ok || code === 'CAPTURE_NOTICE_CANCELLED') return { ok };
    return { ok, error: 'The question about screenshots could not be shown. Please try again.' };
  });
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
    if (!supportsAutoStart()) {
      delete safePatch.autoStartWithPoe2;
      delete safePatch.autoStartPending;
    }
    delete safePatch.pobCustomDir;
    delete safePatch.legalAcceptance;
    delete safePatch.jitSeen;
    if (safePatch.autoCheckUpdatesAndGuides !== undefined) {
      safePatch.autoCheckUpdatesAndGuides = safePatch.autoCheckUpdatesAndGuides === true;
    }
    const prevCfg = loadClientConfig();
    if (safePatch.guideEdits) {
      const edits = safePatch.guideEdits;
      // Only edits explicitly made during this outage can follow it
      // into the first recovered session. Older login edits stay behind.
      if (guideRecovery && edits.session === guideRecovery.from && prevCfg.guideSession === guideRecovery.to
          && edits.session !== prevCfg.guideSession) {
        edits.session = prevCfg.guideSession;
        edits.actions = recoveredGuideActions(edits.actions, false);
        if (prevCfg.guideEdits?.session === edits.session) edits.actions.unshift(...prevCfg.guideEdits.actions);
      }
      // A delayed snapshot can arrive after a newer click or after a
      // claim. Preserve the queue's suffix and consume each click once.
      const idsOf = action => action.moves ? action.moves.map(move => move.id) : [action.id];
      if (prevCfg.guideEdits?.session === edits.session) {
        const present = new Set(edits.actions.flatMap(idsOf));
        for (const action of prevCfg.guideEdits.actions) {
          if (idsOf(action).some(id => id && !present.has(id))) edits.actions.push(action);
        }
      }
      const assigned = prevCfg.guideAssignment;
      const claimed = new Set((assigned?.session === edits.session ? assigned.actions : []).flatMap(idsOf).filter(Boolean));
      const unclaimed = ({ id }) => !id || (!claimed.has(id) && claimed.add(id));
      edits.actions = edits.actions.flatMap(action => {
        if (!action.moves) return unclaimed(action) ? [action] : [];
        const moves = action.moves.filter(unclaimed);
        return moves.length ? [{ ...action, moves }] : [];
      });
      if (!edits.session || edits.session !== prevCfg.guideSession) delete safePatch.guideEdits;
      else if (!logWatcher.waitingForLog && logWatcher.character && !edits.actions.some((action) => action.moves)) {
        // The level-up may have overtaken the checkbox IPC. There may never be another.
        Object.assign(safePatch, assignGuideEdits(prevCfg, edits, logWatcher.character.name, null, edits.session));
      }
    }
    if (safePatch.hotkeys) Object.assign(safePatch, readAskHotkeys(safePatch.hotkeys, prevCfg.askHotkeysCustomized));
    const next = saveClientConfig(safePatch);
    if (configFile.hasPendingWrite() || readClientConfig().isUnread) {
      throw new Error('Windows is blocking the settings file. Close any program using it and save again before quitting.');
    }
    const autoStartFailed = syncSavedSettings(next, safePatch.autoStartWithPoe2 !== undefined) === false;
    const hasNewKeys = safePatch.hotkeys !== undefined || safePatch.quickChatHotkeys !== undefined;
    const saved = Boolean(next.autoStartPending) === autoStartFailed ? next : loadClientConfig();
    const { cfg, keys } = hasNewKeys && acceptedServicesStarted ? registerPrimaryHotkeys(saved) : syncHotkeys(saved);
    return { ...toPageConfig(cfg, keys), autoStartFailed };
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
    try {
      return saveBuildFromPage(build);
    } catch (error) {
      return { ok: false, error: error.message || 'Build could not be saved.' };
    }
  });
  const saveBuildFromPage = (build) => {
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
  };
  ipcMain.handle('pob:analyze-build', (_e, { build, primarySkills, selectedSkillGroups, pobLab = null, focusTick = 4, budget = '1-5 div', league = 'Conquerors of Wraeclast' } = {}) => {
    if (!build || typeof build !== 'object') return { ok: false, analysis: null };
    return {
      ok: true,
      analysis: analyzeBuild(build, {
        primarySkills, selectedSkillGroups,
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
    pobBridge.saveCharacterMemoryAsync(characterName || '', patch || {})
  );
  ipcMain.handle('pob:engine-status', () => pobEngine.getAvailability());
  /** Works on the build that is sent along, else on the saved one of that character. */
  const onBuildXml = (work, whenFailed) => async (_e, payload = {}) => {
    try {
      const xml = payload.rawXml || pobBridge.loadSavedBuild(payload.characterName || '')?.rawXml || '';
      if (!xml) return { ok: false, error: 'Import your character from Path of Building 2 once more to use this.' };
      return await work(xml, payload);
    } catch (err) {
      return { ok: false, error: err.message || whenFailed };
    }
  };
  const CALCULATION_FAILED = 'Path of Building 2 could not calculate this.';
  ipcMain.handle('pob:engine-load', onBuildXml((xml, payload) => pobEngine.loadBuildXml(xml, payload.characterName || '', payload), CALCULATION_FAILED));
  ipcMain.handle('pob:engine-lab-report', onBuildXml((xml, payload) => pobEngine.runLabReport(xml, payload), CALCULATION_FAILED));
  ipcMain.handle('pob:engine-simulate-item', onBuildXml((xml, payload) => pobEngine.simulateItem(xml, payload), CALCULATION_FAILED));
  ipcMain.handle('pob:engine-simulate-bundle', onBuildXml((xml, payload) => pobEngine.simulateBundle(xml, payload), CALCULATION_FAILED));
  ipcMain.handle('pob:engine-simulate-whatif', onBuildXml((xml, payload) => pobEngine.simulateWhatIf(xml, payload), CALCULATION_FAILED));
  ipcMain.handle('pob:engine-query', onBuildXml((xml, payload) => pobEngine.queryPobData(xml, payload), CALCULATION_FAILED));
  ipcMain.handle('pob:engine-synergy', onBuildXml((xml, payload) => pobEngine.runSynergyScan(xml, {
    ...payload, slimMode: loadClientConfig().slimMode === true,
  }), CALCULATION_FAILED));
  ipcMain.handle('pob:list-build-planner-files', () => listExistingBuildFiles());
  ipcMain.handle('pob:open-build-planner-dir', () => {
    const dir = getBuildPlannerDir();
    fs.mkdirSync(dir, { recursive: true });
    return shell.openPath(dir);
  });
  ipcMain.handle('pob:export-build-planner', onBuildXml(async (xml, payload) => {
    const destination = payload.mode === 'merge'
      ? writeOrMergeBuildFile({ mode: 'merge', targetFileName: payload.targetFileName, inspectOnly: true })
      : null;
    if (destination && !destination.ok) return destination;
    const exp = await pobEngine.exportPoe2Build(xml, { ...payload, destinationTree: destination?.tree });
    if (!exp?.ok) return { ok: false, error: exp?.error || 'Path of Building 2 could not create the .build file.' };
    return writeOrMergeBuildFile({
      ...exp,
      expectedTree: destination?.tree,
      mode: payload.mode === 'merge' ? 'merge' : 'new',
      targetFileName: payload.targetFileName || '',
      buildName: payload.buildName || payload.characterName || 'PoE2 Companion Build',
    });
  }, 'The .build file could not be saved.'));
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
    const read = await readTextOfSnip('ritual', 2400);
    return read.ok ? { ...read, lines: read.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) } : read;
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
  if (typeof tradeAdviserService !== 'undefined' && tradeAdviserService) {
    tradeAdviserService.close();
    tradeAdviserService = null;
  }
  if (focusPollTimer) {
    clearInterval(focusPollTimer);
    focusPollTimer = null;
  }
  try { shortcuts.clear(); } catch { /* ignore */ }
  unregisterFocusScopedAutoF2();
  winInput.beginShutdown();
}

function abortShutdown() {
  shutdownInProgress = false;
  winInput.cancelShutdown();
  pobEngine.reopen();
  if (acceptedServicesStarted) {
    const cfg = loadClientConfig();
    registerPrimaryHotkeys(cfg);
    if (!focusPollTimer) armFocusPoll(cfg);
  }
}

async function drainWorkers() {
  if (typeof craftOptimizer !== 'undefined' && craftOptimizer) await craftOptimizer.cancel();
  const pobResult = await pobEngine.close();
  if (!pobResult?.workerExited) throw new Error('Worker exit unconfirmed.');
  if (!pobResult.profileRemoved) diagLog?.record('main', 'pob:profile-cleanup-unconfirmed');
  const { clipboardRecoveryFailed, forcedKill } = await winInput.stopGracefully();
  if (clipboardRecoveryFailed) {
    diagLog?.record('main', 'wininput:clipboard-recovery-unconfirmed');
    dialog.showErrorBox('Check your clipboard', 'PoE2 Companion could not confirm that your clipboard was put back after a chat command. It may hold the chat command instead of what you last copied, so copy your text or picture again before you paste.');
  }
  return { forcedKill };
}
async function drainWorkersAndQuit() {
  await drainWorkers();
  readyToQuit = true;
  app.quit();
}

async function closeAndOpenReleaseInstaller(file) {
  if (shutdownInProgress) return { ok: false, error: 'PoE2 Companion is already closing. Nothing was installed.' };
  beginShutdown();
  try {
    const { forcedKill } = await drainWorkers();
    if (forcedKill) throw new Error('The Windows helper has not confirmed shutdown.');
    configFile.flush();
    if (configFile.hasPendingWrite()) throw new Error("Settings are not yet saved.");
    const error = await shell.openPath(file);
    if (error) throw new Error('The installer could not be opened. Nothing was installed.');
    readyToQuit = true;
    app.quit();
    return { ok: true };
  } catch {
    abortShutdown();
    return { ok: false, error: 'PoE2 Companion could not close its tools or open the installer. Nothing was installed.' };
  }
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
  const saved = configFile.flush();
  if (saved && appliedAutoStart !== undefined) syncSavedSettings(saved, false, true);
  if (diagLog) diagLog.flush();
  if (focusPollTimer) {
    clearInterval(focusPollTimer);
    focusPollTimer = null;
  }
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

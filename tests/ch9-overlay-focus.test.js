'use strict';
require('./helpers/isolated-env');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pointInGameWindow, canCloseToGame } = require('../overlay/modal-focus-policy');
const read = (...parts) => fs.readFileSync(path.join(__dirname, '..', 'overlay', ...parts), 'utf8');
const main = read('main.js').replace(/\r\n/g, '\n');
const preload = read('preload.js');
const renderer = read('renderer', 'app.js');
const input = read('win-input.js');
const publicEdition = true;

function declaration(name) {
  const match = main.match(new RegExp('^(?:async )?function ' + name + '\\([^\\n]*\\) \\{[\\s\\S]*?^\\}', 'm'));
  assert.ok(match, 'missing declaration: ' + name);
  return match[0];
}

const OVERLAY_TITLE = 'PoE2 Companion Overlay';
const SHELL_CLASSES = ['Shell_TrayWnd', 'Shell_SecondaryTrayWnd', 'Progman', 'WorkerW', 'MSTaskSwWClass', 'NotifyIconOverflowWindow'];

// One click beside the panel. `under` is what Windows shows there, `identities` the game's identity at each
// check (the last one stays), and `front` who is in front when it is not the game: 'shell' or another app.
function mockBackdrop({ under = true, bridge = true, focused = true, background = false, auxiliary = false,
  identities = ['100:200'], front = 'shell', cursor = { x: -119, y: 103 },
  afterQuery = () => {}, onFocus = box => { box.actualFocus = false; box.overlayBlurGen++; }, afterIdentity = () => {} } = {}) {
  const events = [], queries = [], focusRequests = [], waits = [];
  const answers = [...identities];
  const identity = async () => { afterIdentity(sandbox); return answers.length > 1 ? answers.shift() : answers[0]; };
  const sandbox = vm.createContext({
    actualFocus: focused, backdropPending: false, focusCheckGen: 1, overlayBlurGen: 0, process: { pid: 4242 },
    externalAppBackgrounded: background, overlayInputYielded: background, externalSnipActive: false, modalOrEditInteractive: true,
    lastPoe2Focused: false, returnFocusToPoe2OnClose: false,
    suppressBlurCloseUntil: Infinity, // the panel opened a moment ago
    mainWindow: { isDestroyed: () => false, isFocused: () => sandbox.actualFocus, blur: () => events.push('blur') },
    screen: { getCursorScreenPoint: () => cursor, dipToScreenPoint: ({ x, y }) => ({ x: x * 2, y: y * 2 }) },
    setTimeout: (fn, ms) => { waits.push(ms); setImmediate(fn); },
    modalFocusAuxiliaryBusy: () => auxiliary,
    winInput: bridge ? {
      isPoe2DirectlyUnderPoint: async (point, pid) => { queries.push({ ...point, pid }); afterQuery(sandbox); return under; },
      focusPoe2: async (request) => { focusRequests.push(publicEdition ? request : { ...request }); onFocus(sandbox); return true; },
      getForegroundPoe2Identity: identity, getPoe2ForegroundIdentity: identity,
      getForegroundOwner: async () => front === OVERLAY_TITLE ? '4242' : SHELL_CLASSES.includes(front) ? 'shell' : front,
      getActiveWindowTitle: async (answer = {}) => { answer.pid = front === 'shell' ? 0 : front === OVERLAY_TITLE ? 4242 : 999; return front === 'shell' ? '' : front; },
      isSnipToolActive: async () => false,
    } : {},
    snipInProgress: false,
    sendToRenderer: (event, data) => events.push({ event, data }),
    keepModalForOtherApp: (snipper = false, point = null, opts = {}) => { sandbox.externalAppBackgrounded = true; events.push(snipper ? 'snip keep-top' : 'step back'); sandbox.lastStepBackOpts = opts; },
    setOverlayInteractive: (...args) => { sandbox.modalOrEditInteractive = false; events.push({ close: args }); },
  });
  vm.runInContext(['dismissOverlayBackdrop', 'isExternalSnipToolTitle', 'isTransientWindowsShellTitle', 'isExternalSnipToolFocused'].map(declaration).join('\n'), sandbox);
  return { run: (clickPoint) => sandbox.dismissOverlayBackdrop(clickPoint), events, queries, focusRequests, waits, sandbox };
}

const handoff = publicEdition ? 1 : { fromOverlay: true, generation: 1 };
// Closed without the game in front yet: hiding the panel and asking for the game again is up to setOverlayInteractive.
function assertClosedToRetry(f) {
  assert.equal(f.events.length, 2);
  assert.equal(f.events[0].event, 'overlay:force-close-modal');
  assert.deepEqual({ ...f.events[0].data }, { mainHandled: true, backdrop: true });
  const [interactive, options] = f.events[1].close;
  assert.deepEqual([interactive, publicEdition ? options : { ...options }], [false, publicEdition ? true : { dismissToGame: true }]);
  assert.equal(f.sandbox.returnFocusToPoe2OnClose, true, 'the return to the game is armed');
  assert.equal(f.sandbox.lastPoe2Focused, false, 'nobody claims yet that the game is in front');
}
function assertClosedToGame(f) {
  assert.equal(f.events.length, 2);
  assert.equal(f.events[0].event, 'overlay:force-close-modal');
  assert.deepEqual({ ...f.events[0].data }, { mainHandled: true, backdrop: true });
  const [interactive, ...rest] = f.events[1].close;
  assert.equal(interactive, false);
  assert.deepEqual(publicEdition ? rest : { ...rest[0] }, publicEdition ? [false, true] : { gameAlreadyFocused: true });
  assert.equal(f.sandbox.lastPoe2Focused, true);
}

test('geometry uses a finite window rectangle, including negative monitor coordinates and half-open edges', () => {
  const game = { x: -120, y: 100, width: 100, height: 25 };
  assert.equal(pointInGameWindow({ x: -120, y: 100 }, game), true);
  assert.equal(pointInGameWindow({ x: -20, y: 110 }, game), false);
  assert.equal(pointInGameWindow({ x: -90, y: 125 }, game), false);
  for (const bad of [undefined, { ...game, width: 0 }, { ...game, height: Infinity }, { ...game, x: '-120' }]) {
    assert.equal(pointInGameWindow({ x: -119, y: 103 }, bad), false);
  }
});

test('a passive blur cannot close the overlay without verified game focus and eligible state', () => {
  const eligible = { active: true, auxiliary: false, insideGrace: false, overlayFocused: false, observedOverlayFocus: true, verifiedGame: true };
  assert.equal(canCloseToGame(eligible), true);
  for (const [key, value] of Object.entries({
    active: false, auxiliary: true, insideGrace: true, overlayFocused: true, observedOverlayFocus: false, verifiedGame: null,
  })) assert.equal(canCloseToGame({ ...eligible, [key]: value }), false, key);
});

test('one backdrop click over the game closes the panel, also right after opening and despite its own blur', async () => {
  const f = mockBackdrop();
  assert.equal((await f.run()).ok, true);
  assert.deepEqual(f.queries, [{ x: -238, y: 206, pid: 4242 }], 'the native helper counts real screen pixels');
  assert.deepEqual(f.focusRequests, [handoff]);
  assert.deepEqual(f.waits, []);
  assertClosedToGame(f);
});

test('a game that came to the front by itself is not asked for focus again', async () => {
  const f = mockBackdrop({ afterQuery: box => { box.actualFocus = false; box.overlayBlurGen++; } });
  assert.equal((await f.run()).ok, true);
  assert.deepEqual(f.focusRequests, []);
  assertClosedToGame(f);
});

test('the handoff corrects a Windows shell detour exactly once and never takes focus from another app', async () => {
  const shell = mockBackdrop({ identities: [null, '100:200'] });
  assert.equal((await shell.run()).ok, true);
  assert.deepEqual([shell.waits, shell.focusRequests], [[60], [handoff, handoff]]);
  assertClosedToGame(shell);

  const late = mockBackdrop({ identities: [null, '100:200'], front: 'Discord' });
  assert.equal((await late.run()).ok, true, 'the game only needed a moment');
  assert.deepEqual([late.waits, late.focusRequests], [[60], [handoff]]);

  const f = mockBackdrop({ identities: [null], front: 'Discord' });
  assert.equal((await f.run()).ok, false);
  assert.deepEqual([f.waits.length, f.focusRequests.length], [1, 1]);
  assert.deepEqual(f.events, ['step back'], 'never closed while another app is in front');
  assert.equal(f.sandbox.modalOrEditInteractive, true);
  assert.equal(f.sandbox.backdropPending, false);
});

test('one click on the game closes the panel even if Windows only lets go of it once it is hidden', async () => {
  // The panel keeps the foreground, or the desktop or a taskbar has it. Nobody else does.
  const refused = mockBackdrop({ identities: [null], front: OVERLAY_TITLE, onFocus: () => {} });
  assert.equal((await refused.run()).ok, true);
  assert.deepEqual(refused.focusRequests, [handoff]);
  assertClosedToRetry(refused);
  for (const front of ['shell', ...SHELL_CLASSES]) {
    const f = mockBackdrop({ identities: [null], front });
    assert.equal((await f.run()).ok, true, front);
    assert.deepEqual(f.focusRequests, [handoff, handoff], front);
    assertClosedToRetry(f);
    assert.equal(f.sandbox.backdropPending, false);
  }

  // The retry still means the clicked game window, and only in the session that the close starts.
  const target = mockBackdrop({ identities: [null] });
  const { WindowsInputBridge } = require('../overlay/win-input');
  const bridge = Object.assign(Object.create(WindowsInputBridge.prototype), target.sandbox.winInput);
  const at = Date.now();
  Object.assign(bridge, { _lastPointPoe2Hwnd: 100, _lastPointPoe2Pid: 200, _lastPointPoe2At: at, _lastPointPoe2Session: 1 });
  target.sandbox.winInput = bridge;
  const close = target.sandbox.setOverlayInteractive;
  target.sandbox.setOverlayInteractive = (...args) => {
    bridge.setInteractiveSession(++target.sandbox.focusCheckGen, false);
    assert.equal(bridge._lastPointPoe2Hwnd, 0, 'the real bridge clears the old session');
    close(...args);
  };
  assert.equal((await target.run()).ok, true);
  assert.deepEqual([bridge._lastPointPoe2Hwnd, bridge._lastPointPoe2Pid, bridge._lastPointPoe2At, bridge._lastPointPoe2Session],
    [100, 200, at, 2]);
});

test('a refused handoff never closes the panel once another app, a folder or another game client was in front', async () => {
  const refuse = result => box => { box.winInput._lastFocusResult = result; box.actualFocus = false; box.overlayBlurGen++; };
  for (const [name, options, change] of [
    ['Chrome', { front: 'Google Chrome' }],
    ['a File Explorer folder', { front: 'Downloads' }],
    ['the helper saw another app', { onFocus: refuse('stale') }],
    ['the game is gone', { onFocus: refuse('not-found') }],
    ['another app was in front for a moment', {}, box => { box.externalAppSeenGen = 0; box.setTimeout = fn => { box.externalAppSeenGen += 1; setImmediate(fn); }; }],
    ['another game client', { identities: ['300:400'] }, box => { box.winInput._lastPointPoe2Hwnd = 100; }],
  ]) {
    const f = mockBackdrop({ identities: [null], ...options });
    change?.(f.sandbox);
    assert.equal((await f.run()).ok, false, name);
    assert.deepEqual([f.events, f.sandbox.modalOrEditInteractive], [['step back'], true], name);
  }
});

test('a backdrop click over another app, the desktop or without a helper neither closes nor focuses the game', async () => {
  for (const options of [{ under: false }, { under: null }, { under: 'poe2' }, { bridge: false }]) {
    const f = mockBackdrop(options);
    assert.equal((await f.run()).ok, false);
    assert.deepEqual([f.events, f.focusRequests], [['step back'], []]);
    assert.equal(f.sandbox.modalOrEditInteractive, true);
    // The panel still has the focus here, so its next click is a new question.
    assert.equal((await f.run()).ok, false);
    assert.deepEqual([f.events, f.focusRequests], [['step back', 'step back'], []]);
    f.sandbox.externalAppBackgrounded = true;
    f.sandbox.actualFocus = false;
    assert.equal((await f.run()).ok, false);
    assert.equal(f.events.length, 2, 'a panel behind another app never catches a handoff');
  }
});

test('blocked, double, and stale backdrop clicks never close or focus anything', async () => {
  for (const options of [
    { background: true }, { focused: false }, { auxiliary: true },
    { afterQuery: box => { box.focusCheckGen++; } },
    { afterQuery: box => { box.externalAppBackgrounded = true; } },
    { afterQuery: box => { box.externalSnipActive = true; } },
    { afterQuery: box => { box.modalOrEditInteractive = false; } },
  ]) {
    const f = mockBackdrop(options);
    const pending = f.run();
    assert.equal((await f.run()).ok, false);
    assert.equal((await pending).ok, false);
    assert.deepEqual([f.events, f.focusRequests], [[], []]);
  }
  for (const change of [box => { box.focusCheckGen++; }, box => { box.externalAppBackgrounded = true; }]) {
    const f = mockBackdrop({ afterIdentity: change });
    assert.equal((await f.run()).ok, false);
    assert.deepEqual(f.events, [], 'a panel reopened or left during the handoff stays');
  }
  const twice = mockBackdrop();
  assert.deepEqual((await Promise.all([twice.run(), twice.run()])).map(({ ok }) => ok), [true, false]);
  assert.equal(twice.focusRequests.length, 1);
});

test('external focus disarms game return and keeps the panel visible; actual panel focus restores its stack', () => {
  const calls = [];
  const sandbox = vm.createContext({
    modalOrEditInteractive: true, externalAppBackgrounded: false, overlayInputYielded: false, overlayLowered: false, lowerOverlayGen: 0, externalSnipActive: false,
    returnFocusToPoe2OnClose: true, gameReturnOnRefocus: true, externalTradeHandoff: false, observedOverlayFocus: false,
    escapeCheckGen: 0, modalEscapeForegroundAllowed: false,
    suspendOverlayEscape: () => calls.push('suspend'), syncModalEscapeShortcut: () => calls.push('restore'),
    mainWindow: {
      isDestroyed: () => false, isVisible: () => true, isFocused: () => false,
      showInactive: () => calls.push('show'), setAlwaysOnTop: (...args) => calls.push(args),
      setIgnoreMouseEvents: value => calls.push(['ignore',value]),
    },
  });
  vm.runInContext(['keepModalForOtherApp','yieldOverlayInput','restoreFocusedModal'].map(declaration).join('\n'), sandbox);
  vm.runInContext('keepModalForOtherApp(true)', sandbox);
  assert.equal(sandbox.returnFocusToPoe2OnClose, false);
  assert.equal(sandbox.externalSnipActive, true);
  assert.deepEqual(calls, ['suspend', ['ignore',true]], 'external snip keeps topmost visibility without lowering');
  sandbox.restoreFocusedModal();
  assert.equal(calls.length,2,'a foreground poll cannot undo the deliberate yield');
  sandbox.restoreFocusedModal(true);
  assert.deepEqual(calls.slice(2), publicEdition ? [['ignore',false],[true,'screen-saver']] : [['ignore',false],[true,'screen-saver'],'restore']);
  assert.equal(sandbox.externalSnipActive, false);
  assert.equal(sandbox.returnFocusToPoe2OnClose, true, 'the game-origin session re-arms only after overlay refocus');
});

test('the backdrop bridge is typed, uses original click coordinates when supplied, and uses no monitor fallback', () => {
  assert.match(preload, /dismissBackdrop: \(point\) => ipcRenderer\.invoke\('overlay:backdrop-click', point\)/);
  assert.match(main, /ipcMain\.handle\('overlay:backdrop-click'.*trusted(?:OverlayHandler|Craft)/);
  assert.match(renderer, /if \(e\.isTrusted && state\.modalOpen\)[\s\S]{0,200}api\.dismissBackdrop\?\.\(point\)/);
  assert.match(declaration('dismissOverlayBackdrop'), /screen\.getCursorScreenPoint\(\)/);
  assert.match(declaration('dismissOverlayBackdrop'), /screen\.dipToScreenPoint\(rawCursor\)[\s\S]*isPoe2DirectlyUnderPoint\(point, process\.pid\)/);
  assert.doesNotMatch(declaration('dismissOverlayBackdrop'), /getPoe2MonitorArea|getDisplayNearestPoint|getPoe2WindowBounds|\.blur\(/);
  assert.match(input, /async isPoe2DirectlyUnderPoint\(/);
});

test('backdrop dismissal uses the original click point even when the cursor drifts before IPC runs', async () => {
  const f = mockBackdrop({ cursor: { x: 900, y: 900 } });
  assert.equal((await f.run({ x: 90, y: 120 })).ok, true);
  assert.deepEqual(f.queries, [{ x: 180, y: 240, pid: 4242 }], 'original click point takes precedence over later cursor position');
});

test('external snipping follows the keep-open path; native and DWM constraints retain source guards', () => {
  assert.match(main, /keepModalForOtherApp\(snipper\)/);
  assert.match(main, /mainWindow\.on\('focus', \(\) => \{\s*foregroundTransitionGen \+= 1;\s*if \(mainWindow\?\.isFocused\(\)\) restoreFocusedModal\(true\)/);
  assert.match(main, /\bheight\s*[:-][^;\n]{0,160}height\s*-\s*1\b|(?:height|h)\s*=\s*[^;\n]{0,160}\.height\s*-\s*1\b/);
});

test('the shipped wrapper uses only the native rectangle reply, rejecting missing or malformed geometry', async () => {
  const { WindowsInputBridge } = require('../overlay/win-input');
  const readBounds = WindowsInputBridge.prototype.getPoe2WindowBounds;
  let commandCount = 0;
  const host = { usingNativeHelper:true, value:'-400,200,300,120,0',
    _send:async (...args) => {
      assert.deepEqual(args, ['POE_WINDOW', '', 800]);
      commandCount += 1;
      return { ok:true, value:host.value };
    },
  };
  assert.deepEqual(await readBounds.call(host), { x:-400, y:200, width:300, height:120, focused:false });
  for (const value of ['not-found', 'minimized', '0,0,0,100,0', '0,0,100,100,yes', '2147483646,0,100,100,0']) {
    host.value = value;
    assert.equal(await readBounds.call(host), null);
  }
  const completed = commandCount;
  host.usingNativeHelper = false;
  assert.equal(await readBounds.call(host), null);
  assert.equal(commandCount, completed);
});

test('the native Public command only describes a verified game window and restores the thread DPI context', () => {
  const source = read('win-helper', 'Poe2WinHelper.cs');
  const query = source.split('private static string DescribePoe2Window()')[1]?.split('private static string GetMonitorArea')[0];
  assert.ok(query);
  assert.match(source, /case "POE_WINDOW":\s*val = DescribePoe2Window\(\);\s*break;/);
  assert.match(query, /IsPoeClientName[\s\S]*"Path of Exile 2"[\s\S]*GetWindowRect[\s\S]*finally[\s\S]*SetThreadDpiAwarenessContext\(before\)/);
  assert.doesNotMatch(query, /MonitorFromWindow|SetForegroundWindow|SendInput|Clipboard/);
});

test('an external snip keeps an already-visible passive HUD topmost and never shows a hidden HUD', () => {
  const calls = [];
  let visible = true;
  const sandbox = vm.createContext({
    modalOrEditInteractive:false, externalAppBackgrounded:false, overlayInputYielded:false, overlayLowered:false, lowerOverlayGen:0, externalSnipActive:false,
    returnFocusToPoe2OnClose:false, suspendOverlayEscape() {},
    mainWindow:{ isDestroyed:() => false, isVisible:() => visible,
      showInactive:() => calls.push('show'), setAlwaysOnTop:(...args) => calls.push(args) },
  });
  vm.runInContext(['yieldOverlayInput','keepModalForOtherApp', 'restorePassiveHudAfterSnip'].map(declaration).join('\n'), sandbox);
  sandbox.keepModalForOtherApp(true);
  assert.deepEqual(calls, [], 'external snip never lowers or hides the visible passive HUD');
  sandbox.restorePassiveHudAfterSnip();
  assert.deepEqual(calls, [[true, 'screen-saver']]);
  visible = false;
  sandbox.keepModalForOtherApp(true);
  assert.deepEqual(calls, [[true, 'screen-saver']]);
});

test('refocusing the Companion undoes click-through left by an external Trade handoff', () => {
  const calls = [];
  const sandbox = vm.createContext({
    modalOrEditInteractive:true, externalTradeHandoff:true, externalAppBackgrounded:true, overlayInputYielded:true, overlayLowered:true, lowerOverlayGen:0, externalTradeSawOtherApp:true,
    externalSnipActive:false, gameReturnOnRefocus:false, escapeCheckGen:0, observedOverlayFocus:false,
    modalEscapeForegroundAllowed:false, syncModalEscapeShortcut() {},
    mainWindow:{ isDestroyed:() => false, isFocused:() => true, setIgnoreMouseEvents:value => calls.push(['clickThrough', value]),
      setAlwaysOnTop:(...args) => calls.push(['top', ...args]) },
  });
  vm.runInContext(declaration('restoreFocusedModal'), sandbox);
  sandbox.restoreFocusedModal(true);
  assert.equal(sandbox.externalTradeHandoff, false);
  assert.deepEqual(calls, [['clickThrough', false], ['top', true, 'screen-saver']]);
});

test('an ordinary Chrome search title does not count as the in-app Trade window', async () => {
  const { box, calls } = openPanel({ functions: ['showOverlayWhereItBelongs'] });
  box.showOverlayWhereItBelongs('poe2 trade - Google Search - Google Chrome', {}, { inPoe2:false, inOverlay:false, inTradeWin:false });
  await settle();
  assert.deepEqual(calls, ['suspend Escape', 'not topmost', 'lower']);
  assert.match(declaration('checkFrontWindow'), /const inTradeWin = tradeBrowser\.isTradeWindowFocused\(\)/);
});

test('a foreground transition during a monitor answer cannot dispatch stale game dismissal', async () => {
  let endMonitor;
  const calls = [];
  const sandbox = vm.createContext({
    focusCheckGen:1, foregroundTransitionGen:0, observedForegroundTitle:null, shutdownInProgress:false, externalTradeHandoff:false,
    unansweredTitles:0, unansweredIdentities:0, lastPoe2Focused:false, lastPoe2Running:true,
    frontWindow:'overlay', gameBehindTray:false, hasOverlayBeenInFront:true, modalOrEditInteractive:true, overlayPausedGame:false,
    lastHotkeyCheckAt:10000, lastShortcutRetryAt:0, lastMonitorCheckAt:0, lastRunningCheckAt:0,
    wantsFocusScopedAutoF2:false, Date:{now:() => 10000},
    loadClientConfig:() => ({}), applyShortcuts() {},
    isExternalSnipToolFocused: async () => false,
    tradeBrowser:{isTradeWindowFocused:() => false}, TRADE_TITLE_RE:/^Trade - Path of Exile$/,
    winInput:{ getActiveWindowTitle:async () => 'Path of Exile 2', getForegroundPoe2Identity:async () => 'game' },
    isOverlayTitle:() => false, mainWindow:{ isDestroyed:() => false, isFocused:() => false },
    followGameMonitor:() => new Promise(resolve => { endMonitor = resolve; }),
    showOverlayWhereItBelongs:() => calls.push('placement'), showUnseenToasts() {}, reportHotkeyProblems() {},
  });
  vm.runInContext(declaration('checkFrontWindow') + '\n' + declaration('isPoe2GameTitle'), sandbox);
  const pending = sandbox.checkFrontWindow();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof endMonitor, 'function');
  sandbox.foregroundTransitionGen += 1;
  endMonitor();
  await pending;
  assert.deepEqual(calls, []);
});

test('a panel never granted foreground stays open after grace; a verified earlier focus permits passive closure', () => {
  const events = [];
  const sandbox = vm.createContext({
    canCloseToGame, focusCheckGen:1, backdropPending:false, tradeReturnedToGame:false, externalAppBackgrounded:false, overlayInputYielded:false,
    observedOverlayFocus:false, hasOverlayBeenInFront:false,
    mainWindow:{isDestroyed:() => false, isFocused:() => false},
    modalOrEditInteractive:true, modalFocusAuxiliaryBusy:() => false, suppressBlurCloseUntil:0,
    returnFocusToPoe2OnClose:false, lastPoe2Focused:false,
    sendToRenderer:(...args) => events.push(args), setOverlayInteractive() {},
  });
  vm.runInContext(declaration('closeWhenGameAlreadyFocused'), sandbox);
  assert.equal(sandbox.closeWhenGameAlreadyFocused(1,true),false);
  assert.deepEqual(events,[]);
  sandbox.observedOverlayFocus = sandbox.hasOverlayBeenInFront = true;
  assert.equal(sandbox.closeWhenGameAlreadyFocused(1,true),true);
  assert.equal(events.length,1);
});

test('external Trade stays open and out of the way through slow browsers and other apps', async () => {
  const { box, calls } = openPanel({ externalTradeHandoff: true, functions: ['showOverlayWhereItBelongs'] });
  const inFront = (title, state = {}) => box.showOverlayWhereItBelongs(title, {}, { inPoe2: false, inOverlay: false, inTradeWin: false, ...state });
  inFront('Path of Exile 2', { inPoe2: true, verifiedGame: true });
  assert.deepEqual(calls, [], 'the still-foreground game does not close a panel before the browser opens');
  assert.equal(box.externalTradeSawOtherApp, false, 'the game is not the browser that the player waits for');
  for (const title of ['Previous tab - Google Chrome', 'Just a moment...', 'Discord']) {
    inFront(title);
    await settle();
  }
  assert.deepEqual([box.modalOrEditInteractive, box.externalTradeHandoff, box.overlayInputYielded], [true, true, false]);
  assert.deepEqual(calls.filter(call => !['suspend Escape', 'lower'].includes(call)), ['not topmost']);
  inFront('Path of Exile 2', { inPoe2: true, verifiedGame: true });
  assert.deepEqual([box.externalTradeHandoff, ...calls.slice(-2)], [false, 'topmost', 'clickable']);
});

// The real functions around a panel that has to make room for another app. `lower` is the helper's answer.
function openPanel({ lower = async () => true, functions = [], ...state } = {}) {
  const calls = [];
  const box = vm.createContext({
    focused: false, visible: true, modalOrEditInteractive: true, backdropPending: false, snipInProgress: false,
    externalAppBackgrounded: false, externalLaunchAt: 0, overlayInputYielded: false, overlayLowered: false, lowerOverlayGen: 0, externalSnipActive: false,
    process: { pid: process.pid }, Date,
    externalTradeHandoff: false, externalTradeSawOtherApp: false, tradeReturnedToGame: false,
    returnFocusToPoe2OnClose: true, gameReturnOnRefocus: true, observedOverlayFocus: true, hasOverlayBeenInFront: true,
    focusCheckGen: 1, overlayBlurGen: 0, escapeCheckGen: 0, modalEscapeForegroundAllowed: false, suppressBlurCloseUntil: 0, lastPoe2Focused: false,
    canCloseToGame, modalFocusAuxiliaryBusy: () => false, hideOverlayCompletely: () => calls.push('hide'),
    suspendOverlayEscape: () => calls.push('suspend Escape'), syncModalEscapeShortcut() {},
    timers: [], setTimeout: (fn, ms) => box.timers.push({ fn, ms }),
    winInput: { lowerOverlayBehindForeground: lower && (async win => { calls.push('lower'); return lower(win); }) },
    mainWindow: {
      isDestroyed: () => false, isVisible: () => box.visible, isFocused: () => box.focused,
      showInactive: () => { box.visible = true; calls.push('show'); }, blur: () => calls.push('blur'),
      setAlwaysOnTop: onTop => calls.push(onTop ? 'topmost' : 'not topmost'),
      setIgnoreMouseEvents: ignore => calls.push(ignore ? 'click-through' : 'clickable'),
    },
    ...state,
  });
  vm.runInContext(['yieldOverlayInput', 'lowerOverlayForOtherApp', 'keepModalForOtherApp', 'raisePanelAboveGame', 'restoreFocusedModal',
    'restorePassiveHudAfterSnip', 'isExternalSnipToolTitle', 'isTransientWindowsShellTitle', 'isOtherExternalAppForeground', 'isExternalSnipToolFocused',
    'openExternalWithOverlayYield', 'closeWhenGameAlreadyFocused', ...functions].map(declaration).join('\n'), box);
  return { box, calls };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test('another app in front gets its place while the panel stays open and clickable behind it', async () => {
  const { box, calls } = openPanel();
  box.keepModalForOtherApp();
  await settle();
  assert.deepEqual(calls, ['suspend Escape', 'not topmost', 'lower']);
  assert.deepEqual([box.modalOrEditInteractive, box.externalAppBackgrounded, box.overlayInputYielded], [true, true, false]);
  assert.equal(box.returnFocusToPoe2OnClose, false);
  box.focused = true; // the player clicks the panel on the second monitor
  box.restoreFocusedModal(true);
  assert.deepEqual(calls.slice(3), ['clickable', 'topmost']);
  assert.equal(box.externalAppBackgrounded, false);
});

test('without a helper that can lower the window, the panel falls back to letting clicks through', async () => {
  for (const lower of [async () => false, async () => { throw new Error('old helper'); }, null]) {
    const { box, calls } = openPanel({ lower });
    box.keepModalForOtherApp();
    await settle();
    assert.deepEqual(calls.filter(call => call !== 'lower'), ['suspend Escape', 'not topmost', 'click-through']);
    assert.equal(box.overlayInputYielded, true);
    if (!lower) continue;
    // A helper that works again makes the panel clickable again.
    box.winInput.lowerOverlayBehindForeground = async () => true;
    await box.lowerOverlayForOtherApp(box.mainWindow);
    assert.deepEqual([calls.at(-1), box.overlayInputYielded], ['clickable', false]);
  }
});

test('an external snipping tool keeps topmost visibility with click-through and is never lowered', async () => {
  const { box, calls } = openPanel();
  box.keepModalForOtherApp(true);
  await settle();
  assert.deepEqual(calls, ['suspend Escape', 'click-through']);
  assert.equal(box.overlayLowered, false, 'snipping never drops topmost');
  await box.lowerOverlayForOtherApp(box.mainWindow);
  assert.equal(box.overlayInputYielded, true, 'the snip is still being drawn over the panel');
  assert.ok(!calls.includes('lower'), 'LOWER_OVERLAY_BEHIND_FG is never issued while snipping');
});

test('browser titles mentioning Snipping Tool are not treated as an external snipping tool', () => {
  const { box } = openPanel();
  assert.equal(box.isExternalSnipToolTitle('Screen Snipping'), true);
  assert.equal(box.isExternalSnipToolTitle('Snipping Tool'), true);
  assert.equal(box.isExternalSnipToolTitle('How to use Snipping Tool - Google Chrome'), false);
  assert.equal(box.isExternalSnipToolTitle('Snipping Tool guide - Microsoft Edge'), false);
});

test('a stale or failed lowering response never leaves a focused panel stuck click-through', async () => {
  const { box, calls } = openPanel({ focused: true, externalAppBackgrounded: false, lower: async () => false });
  await box.lowerOverlayForOtherApp(box.mainWindow);
  assert.equal(box.overlayInputYielded, false);
  assert.equal(box.overlayLowered, false);
  assert.ok(!calls.includes('click-through'));
});

test('a late lowering answer cannot leave a panel behind that the player has clicked again or closed', async () => {
  for (const back of [box => box.restoreFocusedModal(true), box => { box.modalOrEditInteractive = box.externalAppBackgrounded = box.overlayLowered = false; }]) {
    let answer;
    const { box, calls } = openPanel({ lower: () => new Promise(resolve => { answer = resolve; }) });
    box.keepModalForOtherApp();
    back(box);
    const before = calls.length;
    answer(false);
    await settle();
    assert.deepEqual(calls.slice(before), ['topmost']);
    assert.equal(box.overlayInputYielded, false);
  }
});

test('an external link opens above the panel, which goes behind the browser once that is in front', async () => {
  const link = 'https://example.invalid/reference';
  const { box, calls } = openPanel({ focused: true, shell: { openExternal: async url => { calls.push(url); return 'opened'; } } });
  assert.equal(await box.openExternalWithOverlayYield(link), 'opened');
  await settle();
  assert.deepEqual(calls, ['suspend Escape', 'not topmost', 'lower', link, 'lower']);
  assert.deepEqual([box.modalOrEditInteractive, box.externalAppBackgrounded, box.overlayInputYielded], [true, true, false]);
  assert.deepEqual([box.gameReturnOnRefocus, box.returnFocusToPoe2OnClose], [false, false]);
  assert.deepEqual(box.timers.map(({ ms }) => ms), [180]);
  const again = async (focused, background) => {
    const before = calls.length;
    Object.assign(box, { focused, externalAppBackgrounded: background });
    box.timers[0].fn();
    await settle();
    return calls.slice(before);
  };
  assert.deepEqual(await again(false, true), ['lower'], 'a slow browser came up after the first look');
  assert.deepEqual(await again(true, true), [], 'the panel is still in front itself');
  assert.deepEqual(await again(false, false), [], 'the player is already back');

  const failed = openPanel({ focused: true, shell: { openExternal: async () => { throw new Error('no browser'); } } });
  await assert.rejects(failed.box.openExternalWithOverlayYield(link), /no browser/);
  await settle();
  assert.deepEqual([failed.calls.at(-1), failed.box.externalAppBackgrounded, failed.box.timers], ['topmost', false, []]);
  assert.ok(!failed.calls.includes('click-through'));
});

test('losing focus lowers the panel at once, but not during the handoff to the game', async () => {
  const source = main.match(/^  mainWindow\.on\('blur', \(\) => \{([\s\S]*?)^  \}\);/m);
  assert.ok(source, 'missing blur handler');
  const losesFocus = async (backdropPending) => {
    const { box, calls } = openPanel({ backdropPending, foregroundTransitionGen: 0, legalWelcomeActive: false, acceptedServicesStarted: true,
      focusReturnGen: null, contextMenuOpen: false, isFlushingFrame: false, coachWatchMinimized: false, coachPresentationChanging: false,
      isPoe2GameTitle: title => title === 'Path of Exile 2', isOverlayTitle: () => false, tradeBrowser: { isTradeWindowFocused: () => false },
      isExternalSnipToolFocused: async () => false });
    box.winInput.getActiveWindowTitle = async () => 'Discord';
    vm.runInContext('(() => {' + source[1] + '})()', box);
    await settle();
    const atOnce = calls.splice(0);
    await box.timers[0].fn();
    await settle();
    return { atOnce, later: calls, box };
  };
  const discord = await losesFocus(false);
  assert.deepEqual(discord.atOnce, ['suspend Escape', 'suspend Escape', 'not topmost', 'lower']);
  assert.deepEqual(discord.later, ['suspend Escape', 'lower'], 'once more, when the app in front is known');
  assert.deepEqual([discord.box.modalOrEditInteractive, discord.box.externalAppBackgrounded], [true, true]);
  const snipper = await (async () => {
    const { box, calls } = openPanel({ backdropPending: false, foregroundTransitionGen: 0, legalWelcomeActive: false, acceptedServicesStarted: true,
      focusReturnGen: null, contextMenuOpen: false, isFlushingFrame: false, coachWatchMinimized: false, coachPresentationChanging: false,
      isPoe2GameTitle: title => title === 'Path of Exile 2', isOverlayTitle: () => false, tradeBrowser: { isTradeWindowFocused: () => false },
      isExternalSnipToolFocused: async () => true });
    box.winInput.getActiveWindowTitle = async () => 'Screen Snipping';
    vm.runInContext('(() => {' + source[1] + '})()', box);
    await settle();
    return { calls, box };
  })();
  assert.ok(!snipper.calls.includes('not topmost') && !snipper.calls.includes('lower'), 'blur to Screen Snipping never lowers overlay');
  assert.equal(snipper.box.externalSnipActive, true);
  const game = await losesFocus(true);
  assert.deepEqual([game.atOnce, game.later], [['suspend Escape'], []]);
  assert.equal(game.box.externalAppBackgrounded, false);
});

test('the window order wrappers send one exact command and fail closed', async () => {
  const { WindowsInputBridge } = require('../overlay/win-input');
  const sent = [];
  const bridge = Object.assign(Object.create(WindowsInputBridge.prototype), { usingNativeHelper: true, reply: null,
    _send: async (...args) => { sent.push(args); return bridge.reply; } });
  const answer = value => ({ ok: true, value: JSON.stringify(value) });
  const under = (point, pid = 4242) => bridge.isPoe2DirectlyUnderPoint(point, pid);
  bridge.reply = answer({ ok: true, underPoint: 'poe2' });
  assert.equal(await under({ x: -238.4, y: 206.6 }), true);
  assert.deepEqual(sent.splice(0), [['POE_UNDER_POINT', '-238 207 4242', 800]]);
  for (const [point, pid] of [[null, 1], [{ x: NaN, y: 0 }, 1], [{ x: 0, y: 3e9 }, 1], [{ x: 0, y: 0 }, 0], [{ x: 0, y: 0 }, '7'], [{ x: 0, y: 0 }, null]]) assert.equal(await under(point, pid), false);
  assert.deepEqual(sent, [], 'nothing unusable reaches the helper');

  const handle = Buffer.alloc(8);
  handle.writeBigUInt64LE(0x1ff20304n);
  const win = { getNativeWindowHandle: () => handle };
  bridge.reply = answer({ ok: true, lowered: true, behindFg: false });
  assert.equal(await bridge.lowerOverlayBehindForeground(win), false, 'behindFg:false must not be treated as placed behind another app');
  bridge.reply = answer({ ok: true, lowered: true, behindFg: true });
  assert.equal(await bridge.lowerOverlayBehindForeground(win), true);
  assert.equal(await bridge.lowerOverlayBehindForeground({ getNativeWindowHandle: () => handle.subarray(0, 4) }, { x: 100, y: 200 }), true);
  assert.deepEqual(sent.splice(0), [
    ['LOWER_OVERLAY_BEHIND_FG', 0x1ff20304 + ' ' + process.pid, 800],
    ['LOWER_OVERLAY_BEHIND_FG', 0x1ff20304 + ' ' + process.pid, 800],
    ['LOWER_OVERLAY_BEHIND_FG', 0x1ff20304 + ' ' + process.pid + ' 100 200', 800],
  ]);
  for (const bad of [undefined, null, {}, { getNativeWindowHandle: () => 'x' }, { getNativeWindowHandle: () => Buffer.alloc(3) }, { getNativeWindowHandle() { throw new Error('destroyed'); } }]) {
    assert.equal(await bridge.lowerOverlayBehindForeground(bad), false);
  }
  assert.deepEqual(sent, []);

  for (const reply of [{ ok: false, value: 'unknown' }, { ok: false, value: 'timeout' }, { ok: true, value: '' }, { ok: true, value: 'poe2' }, answer(null),
    answer({ ok: false, error: 'not-owned' }), answer({ ok: true, underPoint: 'other', lowered: false }), answer({ underPoint: 'poe2', lowered: true, behindFg: true })]) {
    bridge.reply = reply;
    assert.deepEqual([await under({ x: 1, y: 1 }), await bridge.lowerOverlayBehindForeground(win)], [false, false], JSON.stringify(reply));
  }
  sent.length = 0;
  bridge.reply = answer({ ok: true, underPoint: 'poe2', lowered: true, behindFg: true });
  bridge.usingNativeHelper = false;
  assert.deepEqual([await under({ x: 1, y: 1 }), await bridge.lowerOverlayBehindForeground(win)], [false, false]);
  assert.deepEqual(sent, [], 'the script fallback does not know these commands');
});

test('the native window order commands only read, or move the overlay itself, and restore the thread DPI context', () => {
  const source = read('win-helper', 'Poe2WinHelper.cs').replace(/\r\n/g, '\n');
  const native = name => {
    const match = source.match(new RegExp('^        private static (?:string|IntPtr) ' + name + '\\([^\\n]*\\)\\n        \\{[\\s\\S]*?^        \\}', 'm'));
    assert.ok(match, 'missing: ' + name);
    return match[0];
  };
  const findUnder = native('FindNonOverlayWindowUnderPoint');
  const under = native('DescribeWindowUnderPoint'), lower = native('LowerOverlayBehindForeground');
  const describe = native('DescribePoe2Window');
  assert.match(describe, /IsWindowOnScreen\(hwnd\)/, 'POE_WINDOW must reject cloaked game windows');
  assert.match(source, /case "POE_UNDER_POINT":\s*val = DescribeWindowUnderPoint\(arg\);\s*break;/);
  assert.match(source, /case "LOWER_OVERLAY_BEHIND_FG":(?:\s*\/\/[^\n]*)*\s*val = [^;]*"stale[^;]*: LowerOverlayBehindForeground\(arg\);\s*break;/);
  for (const body of [under, lower]) {
    assert.match(body, /finally\s*\{[^}]*SetThreadDpiAwarenessContext\(before\);\s*\}/);
    assert.doesNotMatch(body, /GetAsyncKeyState|keybd_event|mouse_event|PostMessage|SendMessage|SendInput|SetForegroundWindow|BringWindowToTop|ShowWindow|SetWindowLong|AttachThreadInput|WindowFromPoint|Clipboard/);
  }
  assert.match(findUnder, /GetTopWindow\(IntPtr\.Zero\)[\s\S]*== overlayPid/);
  assert.match(under, /FindNonOverlayWindowUnderPoint\(x, y, overlayPid\)[\s\S]*IsVerifiedPoe2Window\(hwnd\)/);
  assert.doesNotMatch(under + findUnder, /SetWindowPos/);
  assert.ok(lower.indexOf('not-owned') > 0 && lower.indexOf('not-owned') < lower.indexOf('SetWindowPos'), 'ownership is checked before anything moves');
  assert.deepEqual([...lower.matchAll(/SetWindowPos\((\w+), ([\w.]+), 0, 0, 0, 0, orderOnly\)/g)].map(match => match.slice(1)), [['overlay', 'Native.HWND_NOTOPMOST'], ['overlay', 'fg']]);
  assert.equal(lower.split('SetWindowPos(').length, 3, 'no other window is ever moved');
  assert.match(lower, /orderOnly = Native\.SWP_NOMOVE \| Native\.SWP_NOSIZE \| Native\.SWP_NOACTIVATE;/);
});

test('a panel left behind for Discord is back above the game and re-arms Esc return when the player returns to it', async () => {
  const { box, calls } = openPanel({ functions: ['showOverlayWhereItBelongs'] });
  const inFront = (title, state = {}) => box.showOverlayWhereItBelongs(title, {}, { inPoe2: false, inOverlay: false, inTradeWin: false, observedGeneration: 1, ...state });
  inFront('Discord');
  await settle();
  assert.deepEqual(calls.splice(0), ['suspend Escape', 'not topmost', 'lower']);
  inFront('Path of Exile 2', { inPoe2: true, verifiedGame: true });
  assert.deepEqual(calls.splice(0), ['topmost', 'clickable']);
  assert.deepEqual([box.modalOrEditInteractive, box.externalAppBackgrounded, box.gameReturnOnRefocus, box.returnFocusToPoe2OnClose], [true, false, true, true]);
  inFront('Path of Exile 2', { inPoe2: true, verifiedGame: true });
  assert.deepEqual(calls, [], 'it stays open, and a second look changes nothing');
});

test('RC6 fixes: localized snipping probes native picker, Program Manager stays clickable, untitled external app lowers, openExternal without focus transfer recovers, elevated PoE2 backdrop closes', async () => {
  // 1. Localized snipping title ("Recorte de pantalla") still runs native picker probe and never lowers
  const { box: snipBox } = openPanel({
    winInput: { isSnipToolActive: async () => true, lowerOverlayBehindForeground: async () => true },
  });
  assert.equal(await snipBox.isExternalSnipToolFocused('Recorte de pantalla', { allowProcessProbe: true }), true);

  // 2. Program Manager (Windows desktop) is NOT treated as an external app that turns panel click-through; untitled external PID IS
  assert.equal(snipBox.isOtherExternalAppForeground('Program Manager', 'shell'), false);
  assert.equal(snipBox.isOtherExternalAppForeground('', 'shell'), false);
  assert.equal(snipBox.isOtherExternalAppForeground('', String(process.pid)), false);
  assert.equal(snipBox.isOtherExternalAppForeground('', '99999'), true);

  // 3. Successful external link where focus stays on overlay never leaves it click-through and recovers on foreground poll after grace
  let fakeNow = 10000;
  const { box: extBox, calls: extCalls } = openPanel({
    focused: true,
    lower: async () => false,
    Date: { now: () => fakeNow },
    shell: { openExternal: async () => true },
  });
  await extBox.openExternalWithOverlayYield('https://example.com');
  await settle();
  assert.equal(extBox.overlayInputYielded, false, 'focused panel must never become click-through');
  assert.equal(extBox.timers.length, 1);
  assert.equal(extBox.timers[0].ms, 180);
  fakeNow += 1300;
  extBox.restoreFocusedModal(false);
  assert.equal(extBox.externalAppBackgrounded, false);
  assert.equal(extBox.overlayLowered, false);
  assert.ok(extCalls.includes('topmost'));

  // 4. Desktop backdrop click keeps overlay lowered without popping back topmost or going click-through
  const { box: deskBox, calls: deskCalls } = openPanel({ focused: true, lower: async () => false });
  deskBox.keepModalForOtherApp(false, { x: 10, y: 10 }, { keepLoweredIfFocused: true });
  deskBox.externalAppBackgrounded = false;
  await settle();
  assert.deepEqual(deskCalls, ['suspend Escape', 'not topmost', 'lower', 'clickable']);
  assert.equal(deskBox.overlayLowered, true);
  assert.equal(deskBox.overlayInputYielded, false);

  // 5. Elevated PoE 2 directly under backdrop click closes cleanly
  const elev = mockBackdrop({ under: 'elevated' });
  assert.equal((await elev.run()).ok, true);
  assert.equal(elev.sandbox.modalOrEditInteractive, false);

  // 6. Snipping started while backdrop query is pending keeps topmost instead of lowering
  const snipPending = mockBackdrop({ under: false });
  snipPending.sandbox.winInput.isSnipToolActive = async () => true;
  assert.equal((await snipPending.run()).ok, false);
  assert.deepEqual(snipPending.events, ['snip keep-top']);

  // 7. Elevated PoE2 hit-test returning while snipping is active keeps topmost instead of closing
  const elevSnip = mockBackdrop({ under: 'elevated' });
  elevSnip.sandbox.winInput.isSnipToolActive = async () => true;
  assert.equal((await elevSnip.run()).ok, false);
  assert.equal(elevSnip.sandbox.modalOrEditInteractive, true);
  assert.deepEqual(elevSnip.events, ['snip keep-top']);

  // 8. External Trade launch without focus transfer recovers after 2.5s grace
  let tradeNow = 50000;
  const { box: tradeBox } = openPanel({
    focused: true,
    externalTradeHandoff: true,
    externalTradeSawOtherApp: false,
    externalAppBackgrounded: true,
    externalLaunchAt: tradeNow,
    overlayLowered: true,
    Date: { now: () => tradeNow },
  });
  tradeNow += 1500;
  tradeBox.restoreFocusedModal(false);
  assert.equal(tradeBox.externalTradeHandoff, true, 'still inside 2.5s Trade launch grace');
  tradeNow += 1100;
  tradeBox.restoreFocusedModal(false);
  assert.equal(tradeBox.externalTradeHandoff, false);
  assert.equal(tradeBox.externalAppBackgrounded, false);
  assert.equal(tradeBox.overlayLowered, false);

  // 9. Finishing an external snip onto Windows desktop (Program Manager) clears click-through
  const { box: snipExitBox, calls: snipExitCalls } = openPanel({
    focused: false,
    functions: ['showOverlayWhereItBelongs'],
  });
  snipExitBox.showOverlayWhereItBelongs('Screen Snipping', {}, { inPoe2: false, inOverlay: false, inTradeWin: false, snipperActive: true, otherAppForeground: false });
  assert.equal(snipExitBox.externalSnipActive, true);
  assert.equal(snipExitBox.overlayInputYielded, true);
  snipExitCalls.length = 0;
  snipExitBox.showOverlayWhereItBelongs('Program Manager', {}, { inPoe2: false, inOverlay: false, inTradeWin: false, snipperActive: false, otherAppForeground: false });
  assert.equal(snipExitBox.externalSnipActive, false);
  assert.equal(snipExitBox.overlayInputYielded, false);
  assert.deepEqual(snipExitCalls, ['topmost', 'clickable']);

  // 10. Ordinary document titles (Snipping Tool.txt - Notepad) are NOT snipping tools
  assert.equal(snipBox.isExternalSnipToolTitle('Snipping Tool.txt - Notepad'), false);
  assert.equal(snipBox.isExternalSnipToolTitle('Snipping Tool'), true);
  assert.equal(snipBox.isExternalSnipToolTitle('Screen Snipping'), true);

  // 11. Trade launch with no focus transfer + direct return to PoE 2 (or elevated PoE 2) raises panel after 2.5s
  let gameTradeNow = 60000;
  const { box: gameTradeBox, calls: gameTradeCalls } = openPanel({
    focused: false,
    externalTradeHandoff: true,
    externalTradeSawOtherApp: false,
    externalAppBackgrounded: true,
    externalLaunchAt: gameTradeNow,
    overlayLowered: true,
    overlayInputYielded: true,
    Date: { now: () => gameTradeNow },
    functions: ['showOverlayWhereItBelongs'],
  });
  gameTradeNow += 2600;
  gameTradeBox.showOverlayWhereItBelongs('Path of Exile 2', {}, { inPoe2: true, inOverlay: false, inTradeWin: false, verifiedGame: false });
  assert.equal(gameTradeBox.externalTradeHandoff, false);
  assert.equal(gameTradeBox.overlayInputYielded, false);
  assert.deepEqual(gameTradeCalls, ['topmost', 'clickable']);

  // 12. Delayed backdrop snip title after Companion blur -> focus cycle NEVER makes focused panel click-through
  let releaseTitle;
  const lateSnip = mockBackdrop({ under: false });
  lateSnip.sandbox.winInput.getActiveWindowTitle = () => new Promise((resolve) => { releaseTitle = resolve; });
  const pendingLate = lateSnip.run();
  await settle();
  lateSnip.sandbox.overlayBlurGen += 1;
  lateSnip.sandbox.actualFocus = true;
  releaseTitle('Screen Snipping');
  assert.equal((await pendingLate).ok, false);
  assert.deepEqual(lateSnip.events, [], 'stale backdrop after blur+refocus must neither snip-lock nor lower');

  // 13. Delayed backdrop click returning poe2 after blur -> refocus MUST NOT steal focus or close panel
  let releaseUnder;
  const stalePoe2 = mockBackdrop({ under: true });
  stalePoe2.sandbox.winInput.isPoe2DirectlyUnderPoint = () => new Promise((resolve) => { releaseUnder = resolve; });
  const pendingPoe2 = stalePoe2.run();
  await settle();
  stalePoe2.sandbox.overlayBlurGen += 1;
  stalePoe2.sandbox.actualFocus = true;
  releaseUnder(true);
  assert.equal((await pendingPoe2).ok, false);
  assert.deepEqual(stalePoe2.focusRequests, [], 'stale backdrop after blur+refocus must not call FOCUS_POE');
  assert.deepEqual(stalePoe2.events, []);

  // 14. Failed Trade popup fallback to openExternal during active manual snipping must NOT clear snip or lower
  const { box: snipFallbackBox, calls: snipFallbackCalls } = openPanel({
    focused: false,
    externalSnipActive: true,
    overlayInputYielded: true,
    shell: { openExternal: async () => true },
  });
  await snipFallbackBox.openExternalWithOverlayYield('https://www.pathofexile.com/trade2');
  await settle();
  assert.equal(snipFallbackBox.externalSnipActive, true);
  assert.deepEqual(snipFallbackCalls, [], 'openExternal during active snipping must never lower overlay');

  // 15. Intervening refocus followed by switching away (Chrome -> Companion -> Desktop) STILL invalidates pending backdrop click
  let releaseLaterPoe2;
  const multiSwitch = mockBackdrop({ under: true });
  multiSwitch.sandbox.overlayFocusGen = 0;
  multiSwitch.sandbox.winInput.isPoe2DirectlyUnderPoint = () => new Promise((resolve) => { releaseLaterPoe2 = resolve; });
  const pendingMulti = multiSwitch.run();
  await settle();
  multiSwitch.sandbox.overlayBlurGen += 1; // Chrome
  multiSwitch.sandbox.overlayFocusGen += 1; // back to Companion
  multiSwitch.sandbox.overlayBlurGen += 1; // away to Windows desktop
  multiSwitch.sandbox.actualFocus = false;
  releaseLaterPoe2(true);
  assert.equal((await pendingMulti).ok, false);
  assert.deepEqual(multiSwitch.focusRequests, [], 'monotonic overlayFocusGen must block focus theft even after switching away again');

  // 16. Snip exit with Companion's own title clears click-through cleanly
  const { box: ownSnipExit, calls: ownSnipCalls } = openPanel({
    focused: true,
    externalSnipActive: true,
    overlayInputYielded: true,
    functions: ['showOverlayWhereItBelongs'],
  });
  ownSnipExit.showOverlayWhereItBelongs('PoE2 Companion Overlay', {}, { inPoe2: false, inOverlay: true, inTradeWin: false, snipperActive: false, otherAppForeground: true });
  assert.equal(ownSnipExit.externalSnipActive, false);
  assert.equal(ownSnipExit.overlayInputYielded, false);
  assert.ok(ownSnipCalls.includes('clickable'));

  // 17. Delayed POE_UNDER_POINT after switching Chrome -> Windows desktop (shell) NEVER calls focusPoe2 or 60ms shell retry
  let releaseExternalSwitch;
  const extSwitch = mockBackdrop({ under: true, front: 'shell', identities: [null, null] });
  extSwitch.sandbox.winInput.isPoe2DirectlyUnderPoint = () => new Promise((resolve) => { releaseExternalSwitch = resolve; });
  const pendingExtSwitch = extSwitch.run();
  await settle();
  extSwitch.sandbox.overlayBlurGen += 1; // switched to Chrome -> desktop without refocusing Companion
  extSwitch.sandbox.actualFocus = false;
  releaseExternalSwitch(true);
  assert.equal((await pendingExtSwitch).ok, false);
  assert.deepEqual(extSwitch.focusRequests, [], 'must never call FOCUS_POE from Program Manager after switching away');
  assert.deepEqual(extSwitch.waits, [], 'must skip 60ms shell retry when Companion did not start focus handoff');

  // 18. Delayed poe2-elevated while Chrome is foreground NEVER closes panel
  let releaseElevChrome;
  const elevChrome = mockBackdrop({ under: 'elevated', front: 'Google Chrome' });
  elevChrome.sandbox.winInput.isPoe2DirectlyUnderPoint = () => new Promise((resolve) => { releaseElevChrome = resolve; });
  const pendingElevChrome = elevChrome.run();
  await settle();
  elevChrome.sandbox.overlayBlurGen += 1;
  elevChrome.sandbox.actualFocus = false;
  releaseElevChrome('elevated');
  assert.equal((await pendingElevChrome).ok, false);
  assert.equal(elevChrome.sandbox.modalOrEditInteractive, true, 'must not close panel while Chrome is foreground');

  // 19. Stale initial FOCUS_POE (Chrome foreground) followed by Program Manager NEVER triggers 60ms shell retry
  const staleRetry = mockBackdrop({
    under: true,
    identities: [null, '100:200'],
    front: 'shell',
    onFocus: (box) => { box.winInput._lastFocusResult = 'stale'; box.actualFocus = false; box.overlayBlurGen++; },
  });
  assert.equal((await staleRetry.run()).ok, false);
  assert.deepEqual(staleRetry.focusRequests, [handoff], 'stale FOCUS_POE must abort 60ms shell retry');
  assert.deepEqual(staleRetry.waits, [], 'stale FOCUS_POE must skip 60ms shell wait');

  // 20. Delayed lowerOverlayForOtherApp resolving after manual snipping starts restores topmost
  let releaseDelayedLower;
  const snipRace = openPanel({
    focused: false,
    lower: () => new Promise((resolve) => { releaseDelayedLower = resolve; }),
  });
  const pendingLower = snipRace.box.lowerOverlayForOtherApp(snipRace.box.mainWindow);
  await settle();
  snipRace.box.keepModalForOtherApp(true);
  const topmostBeforeResolve = snipRace.calls.filter((c) => c === 'topmost').length;
  releaseDelayedLower(true);
  await pendingLower;
  assert.equal(snipRace.box.externalSnipActive, true);
  assert.equal(snipRace.calls.at(-1), 'topmost', 'late lowerOverlay resolution during active snip must restore topmost');
  assert.ok(snipRace.calls.filter((c) => c === 'topmost').length > topmostBeforeResolve);

  // 21. Elevated-game backdrop where Chrome becomes foreground during IS_SNIP_ACTIVE re-reads live title and stays open
  let releaseSnipCheck;
  let elevLiveTitle = 'Path of Exile 2';
  let snipProbeCalls = 0;
  const elevMidSwitch = mockBackdrop({ under: 'elevated', front: 'Google Chrome' });
  elevMidSwitch.sandbox.isPoe2GameTitle = (t) => /^path of exile 2$/i.test(String(t || '').trim());
  elevMidSwitch.sandbox.winInput.getActiveWindowTitle = async (ans = {}) => { ans.pid = 777; return elevLiveTitle; };
  elevMidSwitch.sandbox.winInput.isSnipToolActive = () => (++snipProbeCalls === 1
    ? new Promise((resolve) => { releaseSnipCheck = resolve; })
    : Promise.resolve(false));
  const pendingElevMid = elevMidSwitch.run();
  await settle();
  elevLiveTitle = 'Google Chrome';
  elevMidSwitch.sandbox.actualFocus = false;
  elevMidSwitch.sandbox.overlayBlurGen += 1;
  releaseSnipCheck(false);
  assert.equal((await pendingElevMid).ok, false);
  assert.equal(elevMidSwitch.sandbox.modalOrEditInteractive, true, 'must re-check live title after IS_SNIP_ACTIVE');

  // 22. Intervening Chrome -> Program Manager foreground transition during 60ms wait aborts second FOCUS_POE
  const fgRace = mockBackdrop({ under: true, identities: [null, '100:200'], front: 'shell' });
  fgRace.sandbox.foregroundTransitionGen = 5;
  fgRace.sandbox.setTimeout = (fn, ms) => {
    fgRace.waits.push(ms);
    fgRace.sandbox.foregroundTransitionGen += 2; // Chrome at 12ms, Program Manager at 40ms
    setImmediate(fn);
  };
  assert.equal((await fgRace.run()).ok, true);
  assert.deepEqual(fgRace.focusRequests, [handoff], 'intervening foreground transitions during 60ms wait must skip second FOCUS_POE');

  // 23. Elevated-game backdrop rejects untitled external app AND "PoE2 Companion - Google Chrome" via OS owner PID
  for (const [liveTitle, liveOwner] of [['', '9999'], ['PoE2 Companion - Google Chrome', '8888']]) {
    const elevExt = mockBackdrop({ under: 'elevated', front: liveOwner });
    elevExt.sandbox.foregroundTransitionGen = 0;
    elevExt.sandbox.isPoe2GameTitle = (t) => /^path of exile 2$/i.test(String(t || '').trim());
    let titleCalls = 0;
    elevExt.sandbox.winInput.getActiveWindowTitle = async () => (++titleCalls === 1 ? 'Path of Exile 2' : liveTitle);
    elevExt.sandbox.winInput.getForegroundOwner = async () => liveOwner;
    assert.equal((await elevExt.run()).ok, false);
    assert.equal(elevExt.sandbox.modalOrEditInteractive, true, `must not close over ${liveTitle || 'untitled app'}`);
  }

  // 24. Intervening foreground transition DURING the second FOREGROUND_OWNER lookup still aborts second FOCUS_POE
  const fgDuringOwner = mockBackdrop({ under: true, identities: [null, '100:200'], front: 'shell' });
  fgDuringOwner.sandbox.foregroundTransitionGen = 10;
  let ownerCalls = 0;
  fgDuringOwner.sandbox.winInput.getForegroundOwner = async () => {
    ownerCalls += 1;
    if (ownerCalls === 2) fgDuringOwner.sandbox.foregroundTransitionGen += 2; // Chrome -> Program Manager during lookup
    return 'shell';
  };
  assert.equal((await fgDuringOwner.run()).ok, true);
  assert.deepEqual(fgDuringOwner.focusRequests, [handoff], 'foreground transition during second FOREGROUND_OWNER lookup must block second FOCUS_POE');

  // 25. Elevated-game backdrop where Chrome PID 8888 takes foreground between title and owner recheck stays open
  const elevSwitchOwner = mockBackdrop({ under: 'elevated', front: '8888' });
  elevSwitchOwner.sandbox.foregroundTransitionGen = 3;
  elevSwitchOwner.sandbox.isPoe2GameTitle = (t) => /^path of exile 2$/i.test(String(t || '').trim());
  let elevOwnerCalls = 0;
  elevSwitchOwner.sandbox.winInput.getActiveWindowTitle = async () => 'Path of Exile 2';
  elevSwitchOwner.sandbox.winInput.getForegroundOwner = async () => {
    elevOwnerCalls += 1;
    if (elevOwnerCalls === 1) return '7777';
    elevSwitchOwner.sandbox.foregroundTransitionGen += 1;
    return '8888';
  };
  assert.equal((await elevSwitchOwner.run()).ok, false);
  assert.equal(elevSwitchOwner.sandbox.modalOrEditInteractive, true, 'owner mismatch / foreground transition must override earlier game title');

  // 26. Single delayed Program Manager foreground notification (EVEN WITH poll title-diff double bump!) STILL allows shell retry,
  // while two OS foreground events (even if replayed as shell, shell) STILL block retry!
  const delayedShell = mockBackdrop({ under: true, identities: [null, '100:200'], front: 'shell' });
  delayedShell.sandbox.foregroundTransitionGen = 10;
  delayedShell.sandbox.osFgEventGen = 5;
  delayedShell.sandbox.externalAppSeenGen = 0;
  delayedShell.sandbox.setTimeout = (fn, ms) => {
    delayedShell.waits.push(ms);
    delayedShell.sandbox.osFgEventGen += 1; // single EVENT|FOREGROUND|shell
    delayedShell.sandbox.foregroundTransitionGen += 2; // event + checkFrontWindow title diff
    setImmediate(fn);
  };
  assert.equal((await delayedShell.run()).ok, true);
  assert.deepEqual(delayedShell.focusRequests, [handoff, handoff], 'single delayed EVENT|FOREGROUND|shell + poll must not block 1-click PoE 2 retry');

  const doubleOsEvent = mockBackdrop({ under: true, identities: [null, '100:200'], front: 'shell' });
  doubleOsEvent.sandbox.foregroundTransitionGen = 10;
  doubleOsEvent.sandbox.osFgEventGen = 5;
  doubleOsEvent.sandbox.externalAppSeenGen = 0;
  doubleOsEvent.sandbox.setTimeout = (fn, ms) => {
    doubleOsEvent.waits.push(ms);
    doubleOsEvent.sandbox.osFgEventGen += 2; // two OS events (Chrome -> desktop)
    doubleOsEvent.sandbox.foregroundTransitionGen += 2;
    setImmediate(fn);
  };
  assert.equal((await doubleOsEvent.run()).ok, true);
  assert.deepEqual(doubleOsEvent.focusRequests, [handoff], 'two OS foreground events must still suppress retry even if both resolve to shell');

  // 31. Elevated-game backdrop rejects a DIFFERENT PoE 2 client (300:400 when clicked client was HWND 100)
  const elevWrongClient = mockBackdrop({ under: 'elevated', identities: ['300:400'], front: 'shell' });
  elevWrongClient.sandbox.foregroundTransitionGen = 0;
  elevWrongClient.sandbox.isPoe2GameTitle = (t) => /^path of exile 2$/i.test(String(t || '').trim());
  elevWrongClient.sandbox.winInput._lastPointPoe2Hwnd = 100;
  elevWrongClient.sandbox.winInput.getActiveWindowTitle = async () => 'Path of Exile 2';
  elevWrongClient.sandbox.winInput.getForegroundOwner = async () => '400';
  assert.equal((await elevWrongClient.run()).ok, false);
  assert.equal(elevWrongClient.sandbox.modalOrEditInteractive, true, 'elevated backdrop must not close when another PoE 2 client is active');

  // 30. Clicked PoE 2 HWND 100 refuses to close if a DIFFERENT PoE 2 client (300:400) is foreground, and clears target in finally
  const wrongClient = mockBackdrop({ under: true, identities: ['300:400', '300:400'], front: 'shell' });
  wrongClient.sandbox.winInput._lastPointPoe2Hwnd = 100;
  let cleared = false;
  wrongClient.sandbox.winInput.clearPointPoe2Target = () => { cleared = true; wrongClient.sandbox.winInput._lastPointPoe2Hwnd = 0; };
  assert.equal((await wrongClient.run()).ok, false);
  assert.equal(wrongClient.sandbox.modalOrEditInteractive, true, 'must not close panel when a different PoE 2 client HWND is active');
  assert.equal(cleared, true, 'backdrop finally block must clear cached point HWND');

  // 27. Chrome -> Program Manager transitions DURING the first FOREGROUND_OWNER lookup abort second FOCUS_POE
  const firstLookupRace = mockBackdrop({ under: true, identities: [null, '100:200'], front: 'shell' });
  firstLookupRace.sandbox.foregroundTransitionGen = 20;
  firstLookupRace.sandbox.externalAppSeenGen = 0;
  let firstOwnerCalls = 0;
  firstLookupRace.sandbox.winInput.getForegroundOwner = async () => {
    firstOwnerCalls += 1;
    if (firstOwnerCalls === 1) firstLookupRace.sandbox.foregroundTransitionGen += 2; // Chrome + Program Manager
    return 'shell';
  };
  assert.equal((await firstLookupRace.run()).ok, true);
  assert.deepEqual(firstLookupRace.focusRequests, [handoff], 'transitions during first FOREGROUND_OWNER lookup must block second FOCUS_POE');

  // 28. Stale PoE 2 identity during external Chrome/Snipping transition re-checks and keeps panel open
  const staleId = mockBackdrop({ under: true, identities: ['100:200', null], front: 'Google Chrome' });
  staleId.sandbox.foregroundTransitionGen = 30;
  staleId.sandbox.externalAppSeenGen = 0;
  let idCalls = 0;
  const origIdentity = staleId.sandbox.winInput.getForegroundPoe2Identity;
  staleId.sandbox.winInput.getForegroundPoe2Identity = async () => {
    idCalls += 1;
    const val = await origIdentity();
    if (idCalls === 1) staleId.sandbox.foregroundTransitionGen += 1; // Chrome took foreground mid-IPC
    return val;
  };
  assert.equal((await staleId.run()).ok, false);
  assert.equal(staleId.sandbox.modalOrEditInteractive, true, 'stale game identity must not close panel after external app took focus');

  // 29. lowerOverlayForOtherApp when desktop (shell) returns behindFg:false NEVER traps panel click-through
  const deskPanel = openPanel({ focused: false, lower: async () => false });
  deskPanel.box.winInput.getForegroundOwner = async () => 'shell';
  await deskPanel.box.lowerOverlayForOtherApp(deskPanel.box.mainWindow);
  assert.equal(deskPanel.box.overlayInputYielded, false, 'panel over desktop shell must remain clickable');
  assert.ok(!deskPanel.calls.includes('click-through'));

  // 32. Screen Snipping -> Program Manager -> PoE 2 keeps externalAppBackgrounded=true so panel NEVER auto-closes
  const snipDesk = openPanel({
    focused: false,
    externalSnipActive: true,
    externalAppBackgrounded: true,
    overlayInputYielded: true,
    functions: ['showOverlayWhereItBelongs'],
  });
  snipDesk.box.showOverlayWhereItBelongs('Program Manager', {}, { inPoe2: false, inOverlay: false, inTradeWin: false, snipperActive: false, otherAppForeground: false });
  assert.equal(snipDesk.box.externalSnipActive, false);
  assert.equal(snipDesk.box.overlayInputYielded, false, 'panel remains clickable over Program Manager');
  assert.equal(snipDesk.box.externalAppBackgrounded, true, 'transient desktop after snip must keep externalAppBackgrounded=true so returning to PoE 2 never auto-closes');

  // 33. Elevated-game backdrop rejects unverified 'game' + runs-as-admin (null identity) when expectedElevPid > 0
  const elevAmbiguous = mockBackdrop({ under: 'elevated', identities: [null], front: 'game' });
  elevAmbiguous.sandbox.foregroundTransitionGen = 0;
  elevAmbiguous.sandbox.isPoe2GameTitle = (t) => /^path of exile 2$/i.test(String(t || '').trim());
  elevAmbiguous.sandbox.winInput._lastPointPoe2Hwnd = 100;
  elevAmbiguous.sandbox.winInput._lastPointPoe2Pid = 200;
  elevAmbiguous.sandbox.winInput.getActiveWindowTitle = async () => 'Path of Exile 2';
  elevAmbiguous.sandbox.winInput.getForegroundOwner = async () => 'game';
  assert.equal((await elevAmbiguous.run()).ok, false);
  assert.equal(elevAmbiguous.sandbox.modalOrEditInteractive, true, 'elevated backdrop must reject ambiguous game+null identity when a different elevated client may be active');
});

test('the whole click-out: a panel that Windows will not let go of is hidden first, then the game gets the focus', async () => {
  // After hiding, `next` is who Windows picks. Only the shell or nobody may be replaced by the game.
  for (const [next, returns] of [['Shell_TrayWnd', true], ['WorkerW', true], ['Progman', true], ['Google Chrome', false], ['Downloads', false]]) {
    const calls = [];
    let front = OVERLAY_TITLE, visible = true;
    const pid = () => front === OVERLAY_TITLE ? 4242 : 999;
    const owner = async () => front === GAME ? 'game' : SHELL_CLASSES.includes(front) ? 'shell' : String(pid());
    const identity = async () => front === GAME ? '100:200' : null;
    const GAME = 'Path of Exile 2';
    const { WindowsInputBridge } = require('../overlay/win-input');
    const targetRequests = [];
    let clickAt;
    const bridge = Object.assign(Object.create(WindowsInputBridge.prototype), {
      focusSession: 1, usingNativeHelper: true,
      getForegroundPoe2Identity: identity, getForegroundOwner: owner, isSnipToolActive: async () => false,
      _askWindowOrder: async () => ({ underPoint: 'poe2', hwnd: 100, pid: 200 }),
      async isPoe2DirectlyUnderPoint(...args) {
        const clicked=await WindowsInputBridge.prototype.isPoe2DirectlyUnderPoint.call(this,...args);
        clickAt=this._lastPointPoe2At;
        return clicked;
      },
      async _send(command, argument) {
        if (command==='INTERACTIVE_SESSION') return {ok:true,value:'updated'};
        assert.equal(command,'FOCUS_POE');
        const [,generation,,,hwnd]=argument.split('|').map(Number);
        targetRequests.push([generation,visible,hwnd,this._lastPointPoe2Pid,this._lastPointPoe2At]);
        calls.push(visible ? 'ask while visible' : 'ask when hidden');
        if (!visible) front=GAME;
        return {ok:true,value:visible?'blocked':'focused'};
      }
    });
    const box = vm.createContext({
      process: { pid: 4242 }, setTimeout: fn => setImmediate(fn), screen: { getCursorScreenPoint: () => ({ x: 5, y: 5 }) },
      backdropPending: false, focusCheckGen: 1, overlayBlurGen: 0, overlayFocusGen: 0, externalAppSeenGen: 0, lowerOverlayGen: 0, overlayOpenGen: 0, focusReturnGen: null,
      externalAppBackgrounded: false, overlayInputYielded: false, overlayLowered: false, externalSnipActive: false, externalTradeHandoff: false, externalTradeSawOtherApp: false,
      modalOrEditInteractive: true, lastPoe2Focused: false, returnFocusToPoe2OnClose: false, gameReturnOnRefocus: false, trayOpenedOutsideGame: false,
      legalWelcomeActive: false, acceptedServicesStarted: true, rendererReady: true, coachWatchMinimized: false, snipInProgress: false,
      modalFocusAuxiliaryBusy: () => false, loadClientConfig: () => ({ onlyShowInPoe2: true }), stopHoverWatchdog() {}, recordFocusBreadcrumb() {}, syncModalEscapeShortcut() {},
      sendToRenderer() {}, keepModalForOtherApp: () => calls.push('kept open'), hideOverlayCompletely: () => calls.push('HUD hidden'), flushOverlayWindowFrame() {},
      isPoe2GameTitle: title => title === GAME,
      mainWindow: {
        isDestroyed: () => false, isFocused: () => front === OVERLAY_TITLE, isVisible: () => visible, blur() {}, setFocusable() {}, setAlwaysOnTop() {}, setIgnoreMouseEvents() {},
        hide: () => { visible = false; front = next; calls.push('hide'); }, showInactive: () => { visible = true; calls.push('HUD shown'); },
      },
      winInput: bridge,
    });
    vm.runInContext(['dismissOverlayBackdrop', 'isExternalSnipToolTitle', 'isTransientWindowsShellTitle', 'isExternalSnipToolFocused', 'setOverlayInteractive',
      ...(publicEdition ? [] : ['returnToGame'])].map(declaration).join('\n'), box);
    assert.equal((await box.dismissOverlayBackdrop()).ok, true);
    for (let i = 0; i < 20; i++) await settle();
    assert.deepEqual(calls.filter(call => call !== 'ask while visible'), returns ? ['hide', 'ask when hidden', 'HUD shown'] : ['hide', 'HUD hidden'], next);
    assert.equal(front, returns ? GAME : next);
    assert.equal(box.lastPoe2Focused, returns);
    assert.deepEqual(targetRequests,[[1,true,100,200,clickAt],[2,true,100,200,clickAt],
      ...(returns ? [[2,false,100,200,clickAt]] : [])], next);
  }
});

test('the helper shares input with the thread in front from its own thread, and always lets go again', () => {
  const source = read('win-helper', 'Poe2WinHelper.cs').replace(/\r\n/g, '\n');
  assert.match(source, /\[DllImport\("kernel32\.dll"\)\]\s*public static extern uint GetCurrentThreadId\(\);/);
  const focus = /case "FOCUS_POE":([\s\S]*?)\n {24}case "/.exec(source)[1];
  assert.match(focus, /myTid = Native\.GetCurrentThreadId\(\);/);
  const [, attach, release] = /\btry\n\s*\{\n(\s*attachedFg = [\s\S]*?)\bfinally\n([\s\S]*)/.exec(focus);
  assert.match(attach, /attachedFg = myTid != 0 && fgTid != 0 && myTid != fgTid && Native\.AttachThreadInput\(myTid, fgTid, true\);/);
  assert.match(attach, /attachedTarget = myTid != 0 && targetTid != 0 && myTid != targetTid && targetTid != fgTid &&\s*Native\.AttachThreadInput\(myTid, targetTid, true\);/);
  assert.match(attach, /GetForegroundWindow\(\) == fg && !Native\.IsIconic\([\s\S]*AllowSetForegroundWindow\(targetPid\);\s*Native\.SetForegroundWindow\([\s\S]*BringWindowToTop\(/);
  assert.match(release, /^\s*\{\s*if \(attachedTarget\) Native\.AttachThreadInput\(myTid, targetTid, false\);\s*if \(attachedFg\) Native\.AttachThreadInput\(myTid, fgTid, false\);\s*\}/);
  assert.equal((focus.match(/AttachThreadInput\(/g) || []).length, 4, 'two attaches, two detaches, and never two foreign threads');
  assert.doesNotMatch(focus, /keybd_event|mouse_event|SendInput|PostMessage|SendMessage|GetAsyncKeyState|ShowWindow|SwitchToThisWindow|AppActivate/);
  assert.doesNotMatch(source, /keybd_event|-WindowStyle\s+Hidden/i);
});

test('an untitled taskbar or desktop counts as the Windows shell, a File Explorer folder or an app never does', () => {
  const source = read('win-helper', 'Poe2WinHelper.cs').replace(/\r\n/g, '\n');
  const method = name => new RegExp(`private static \\w+ ${name}\\([\\s\\S]*?\\n {8}\\}\\n`).exec(source)[0];
  const shell = method('IsTransientShellWindow');
  const classes = new RegExp(/GetWindowClassName\(hWnd\), @"(\^\(\?:Shell_[^"]+)"\)\) return false;/.exec(shell)[1]);
  for (const name of SHELL_CLASSES) {
    assert.match(name, classes);
    assert.equal(vm.runInNewContext(`${declaration('isTransientWindowsShellTitle')}; isTransientWindowsShellTitle(${JSON.stringify(name)})`), true, name);
  }
  for (const name of ['CabinetWClass', 'ExploreWClass', 'Chrome_WidgetWin_1', 'Notepad', 'MyWorkerW', 'Shell_TrayWnd2', '']) assert.doesNotMatch(name, classes);
  for (const title of ['Downloads', 'CabinetWClass', 'Google Chrome', 'WorkerW - Notepad', 'Discord', '']) {
    assert.equal(vm.runInNewContext(`${declaration('isTransientWindowsShellTitle')}; isTransientWindowsShellTitle(${JSON.stringify(title)})`), false, title);
  }
  assert.match(shell, /using \(var owner = Process\.GetProcessById\([\s\S]*string\.Equals\(owner\.ProcessName, "explorer", StringComparison\.OrdinalIgnoreCase\)[\s\S]*catch \{ return false; \}/);
  assert.match(method('GetReportedTitle'), /title\.Length == 0 && IsTransientShellWindow\(hWnd\) \? GetWindowClassName\(hWnd\) : title;/);
  assert.match(source, /case "TITLE":\s*val = GetReportedTitle\(Native\.GetForegroundWindow\(\)\);/);
  assert.match(method('WindowOwner'), /if \(IsTransientShellWindow\(hwnd\)\) return "shell";/);
});

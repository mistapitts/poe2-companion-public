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

function mockBackdrop({ bounds, cursor = { x: -119, y: 103 }, bridge = true, focused = true,
  auxiliary = false, afterQuery = () => {}, afterFocus = () => {}, afterIdentity = () => {}, accepted = true, identity = "game", foreground = "Path of Exile 2", conversion } = {}) {
  const events = [], timers = [];
  let queries = 0, attempts = 0;
  const sandbox = vm.createContext({
    pointInGameWindow, backdropPending: false, focusCheckGen: 1, foregroundTransitionGen: 0,
    overlayBlurGen: 0, isPoe2GameTitle: title => title === 'Path of Exile 2',
    setTimeout: (run, ms) => timers.push({run, ms}),
    externalSnipActive: false, modalOrEditInteractive: true, lastPoe2Focused: false, returnFocusToPoe2OnClose: false,
    mainWindow: { isDestroyed: () => false, isFocused: () => focused },
    screen: {
      getCursorScreenPoint: () => cursor,
      screenToDipRect: (_window, rect) => conversion ? conversion(rect) : rect,
    },
    modalFocusAuxiliaryBusy: () => auxiliary,
    winInput: bridge ? {
      getPoe2WindowBounds: async () => { queries += 1; afterQuery(sandbox); return bounds; },
      focusPoe2: async () => { attempts += 1; afterFocus(sandbox); return accepted; },
      getForegroundPoe2Identity: async () => { afterIdentity(sandbox); return identity; },
      getPoe2ForegroundIdentity: async () => { afterIdentity(sandbox); return identity; },
      getForegroundOwner: async () => foreground === 'Taskbar' ? 'shell' : 'unrelated-process',
      getActiveWindowTitle: async options => { if (options) options.known = true; return foreground; },
    } : {},
    sendToRenderer: (event, data) => events.push({ event, data }),
    setOverlayInteractive: (...args) => {
      sandbox.modalOrEditInteractive = false;
      sandbox.focusCheckGen += 1;
      events.push({ close: args });
    },
  });
  vm.runInContext(declaration('dismissOverlayBackdrop'), sandbox);
  return { run: () => vm.runInContext('dismissOverlayBackdrop()', sandbox), timers, events, queries: () => queries, attempts: () => attempts };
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

test('a deliberate verified in-window click dispatches one handoff after DPI conversion', async () => {
  const f = mockBackdrop({
    bounds: { x: -240, y: 200, width: 200, height: 50 },
    conversion: ({ x, y, width, height }) => ({ x: x / 2, y: y / 2, width: width / 2, height: height / 2 }),
  });
  assert.equal((await f.run()).ok, true);
  assert.equal(f.queries(), 1);
  assert.equal(f.events.length, 2);
  assert.equal(f.events[0].event, 'overlay:force-close-modal');
  assert.equal(f.events[0].data.mainHandled, true);
  assert.equal(f.events[1].close[0], false);
  assert.equal(f.attempts(), 1);

});

test('outside rect, no bridge, lost focus, busy capture, and stale generation do not hand off', async () => {
  const bounds = { x: -120, y: 100, width: 100, height: 25 };
  for (const options of [
    { bounds, cursor: { x: -19, y: 103 } }, { bounds, bridge: false }, { bounds, focused: false },
    { bounds, auxiliary: true }, { bounds, afterQuery: state => { state.focusCheckGen += 1; } }, { bounds: null },
    { bounds, afterQuery: state => { state.overlayBlurGen += 1; } },
  ]) {
    const f = mockBackdrop(options);
    assert.equal((await f.run()).ok, false);
    assert.deepEqual(f.events, []);
    assert.equal(f.attempts(), 0);
  }
});

test('a denied, unconfirmed, or superseded native handoff never dismisses; a pending click cannot repeat it', async () => {
  const bounds = { x: -120, y: 100, width: 100, height: 25 };
  for (const options of [{ accepted:false }, { identity:null }, { afterFocus: state => { state.externalSnipActive = true; } }]) {
    const f = mockBackdrop({ bounds, ...options });
    const pending = f.run();
    assert.equal((await f.run()).ok, false);
    assert.equal((await pending).ok, false);
    assert.equal(f.attempts(), 1);
    assert.deepEqual(f.events, []);
  }
});

test('external focus disarms game return and keeps the panel visible; actual panel focus restores its stack', () => {
  const calls = [];
  const sandbox = vm.createContext({
    modalOrEditInteractive: true, externalAppBackgrounded: false, externalSnipActive: false,
    returnFocusToPoe2OnClose: true, gameReturnOnRefocus: true, externalTradeHandoff: false, observedOverlayFocus: false,
    escapeCheckGen: 0, modalEscapeForegroundAllowed: false,
    suspendOverlayEscape: () => calls.push('suspend'), syncModalEscapeShortcut: () => calls.push('restore'),
    mainWindow: {
      isDestroyed: () => false, isVisible: () => true,
      showInactive: () => calls.push('show'), setAlwaysOnTop: (...args) => calls.push(args),
    },
  });
  vm.runInContext(declaration('keepModalForOtherApp') + '\n' + declaration('restoreFocusedModal'), sandbox);
  vm.runInContext('keepModalForOtherApp(true)', sandbox);
  assert.equal(sandbox.returnFocusToPoe2OnClose, false);
  assert.equal(sandbox.externalSnipActive, true);
  assert.deepEqual(calls, ['suspend', [false]]);
  vm.runInContext('restoreFocusedModal()', sandbox);
  assert.deepEqual(calls.slice(2), publicEdition ? [[true, 'screen-saver']] : [[true, 'screen-saver'], 'restore']);
  assert.equal(sandbox.externalSnipActive, false);
  assert.equal(sandbox.returnFocusToPoe2OnClose, true, 'the game-origin session re-arms only after overlay refocus');
});

test('the backdrop bridge is typed and uses no renderer geometry or monitor fallback', () => {
  assert.match(preload, /dismissBackdrop: \(\) => ipcRenderer\.invoke\('overlay:backdrop-click'\)/);
  assert.match(main, /ipcMain\.handle\('overlay:backdrop-click'.*trusted(?:OverlayHandler|Craft)/);
  assert.match(renderer, /if \(e\.isTrusted && state\.modalOpen\).*api\.dismissBackdrop\?\.\(\)/);
  assert.match(declaration('dismissOverlayBackdrop'), /screen\.getCursorScreenPoint\(\)/);
  assert.doesNotMatch(declaration('dismissOverlayBackdrop'), /getPoe2MonitorArea|getDisplayNearestPoint/);
  assert.match(input, /async getPoe2WindowBounds\(/);
});

test('external snipping follows the keep-open path; native and DWM constraints retain source guards', () => {
  assert.match(main, /keepModalForOtherApp\(snipper\)/);
  assert.match(main, /mainWindow\.on\('focus', \(\) => \{\s*foregroundTransitionGen \+= 1;\s*restoreFocusedModal\(\)/);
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

test('an external snip keeps an already-visible passive HUD and restores topmost without showing a hidden HUD', () => {
  const calls = [];
  let visible = true;
  const sandbox = vm.createContext({
    modalOrEditInteractive:false, externalAppBackgrounded:false, externalSnipActive:false,
    returnFocusToPoe2OnClose:false, suspendOverlayEscape() {},
    mainWindow:{ isDestroyed:() => false, isVisible:() => visible,
      showInactive:() => calls.push('show'), setAlwaysOnTop:(...args) => calls.push(args) },
  });
  vm.runInContext(['keepModalForOtherApp', 'restorePassiveHudAfterSnip'].map(declaration).join('\n'), sandbox);
  sandbox.keepModalForOtherApp(true);
  assert.deepEqual(calls, [[false]]);
  sandbox.restorePassiveHudAfterSnip();
  assert.deepEqual(calls, [[false], [true, 'screen-saver']]);
  visible = false;
  sandbox.keepModalForOtherApp(true);
  assert.deepEqual(calls, [[false], [true, 'screen-saver']]);
});

test('refocusing the Companion undoes click-through left by an external Trade handoff', () => {
  const calls = [];
  const sandbox = vm.createContext({
    modalOrEditInteractive:true, externalTradeHandoff:true, externalAppBackgrounded:true,
    externalSnipActive:false, gameReturnOnRefocus:false, escapeCheckGen:0, observedOverlayFocus:false,
    modalEscapeForegroundAllowed:false, syncModalEscapeShortcut() {},
    mainWindow:{ isDestroyed:() => false, setIgnoreMouseEvents:value => calls.push(['clickThrough', value]),
      setAlwaysOnTop:(...args) => calls.push(['top', ...args]) },
  });
  vm.runInContext(declaration('restoreFocusedModal'), sandbox);
  sandbox.restoreFocusedModal();
  assert.equal(sandbox.externalTradeHandoff, false);
  assert.deepEqual(calls, [['clickThrough', false], ['top', true, 'screen-saver']]);
});

test('an ordinary Chrome search title does not count as the in-app Trade window', () => {
  const calls = [];
  const sandbox = vm.createContext({
    modalOrEditInteractive:true, snipInProgress:false, externalTradeHandoff:false,
    externalSnipActive:false, externalAppBackgrounded:false, returnFocusToPoe2OnClose:true,
    modalFocusAuxiliaryBusy:() => false, suspendOverlayEscape() {},
    mainWindow:{ isDestroyed:() => false, isFocused:() => false, isVisible:() => true,
      setAlwaysOnTop:value => calls.push(value) },
  });
  vm.runInContext(['showOverlayWhereItBelongs', 'isExternalSnipToolTitle', 'keepModalForOtherApp', 'restorePassiveHudAfterSnip'].map(declaration).join('\n'), sandbox);
  sandbox.showOverlayWhereItBelongs('poe2 trade - Google Search - Google Chrome', {}, { inPoe2:false, inOverlay:false, inTradeWin:false });
  assert.deepEqual(calls, [false]);
  assert.match(declaration('checkFrontWindow'), /const inTradeWin = tradeBrowser\.isTradeWindowFocused\(\)/);
});

test('a foreground transition during a monitor answer cannot dispatch stale game dismissal', async () => {
  let endMonitor;
  const calls = [];
  const sandbox = vm.createContext({
    focusCheckGen:1, foregroundTransitionGen:0, observedForegroundTitle:null, shutdownInProgress:false, externalTradeHandoff:false,
    unansweredTitles:0, unansweredIdentities:0, lastPoe2Focused:false, lastPoe2Running:true,
    frontWindow:'overlay', gameBehindTray:false, hasOverlayBeenInFront:true, modalOrEditInteractive:true,
    lastHotkeyCheckAt:10000, lastShortcutRetryAt:0, lastMonitorCheckAt:0, lastRunningCheckAt:0,
    wantsFocusScopedAutoF2:false, Date:{now:() => 10000},
    loadClientConfig:() => ({}), applyShortcuts() {},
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
    canCloseToGame, focusCheckGen:1, backdropPending:false, tradeReturnedToGame:false,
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

test('early Backdrop click tolerates its own focus changes, settles immediately, and only corrects verified taskbar focus', async () => {
  const bounds = {x:-120,y:100,width:100,height:25};
  const f = mockBackdrop({ bounds,
    afterQuery: state => { state.foregroundTransitionGen++; },
    afterFocus: state => { state.foregroundTransitionGen++; },
    afterIdentity: state => { state.foregroundTransitionGen++; },
  });
  assert.equal((await f.run()).ok,true);
  assert.equal(f.attempts(),1);
  assert.equal(f.events.length,2);
  assert.equal(publicEdition ? f.events[1].close[2] : f.events[1].close[1].gameAlreadyFocused,true);
  assert.equal(f.timers[0].ms,60);
  await f.timers[0].run();
  assert.equal(f.attempts(),1);
  const shell = mockBackdrop({bounds, foreground:'Taskbar'});
  assert.equal((await shell.run()).ok,true);
  await shell.timers[0].run();
  assert.equal(shell.attempts(),2);
  const foreign = mockBackdrop({bounds, foreground:'Discord', afterIdentity: state => { state.foregroundTransitionGen++; }});
  assert.equal((await foreign.run()).ok,false);
  assert.deepEqual(foreign.events,[]);
});

test('external Trade stays open and goes behind slow browsers and other apps without staying click-through', () => {
  const calls = [];
  const sandbox = vm.createContext({
    modalOrEditInteractive:true, externalTradeHandoff:true, snipInProgress:false,
    returnFocusToPoe2OnClose:true, externalAppBackgrounded:false, externalSnipActive:false,
    suspendOverlayEscape() {},
    mainWindow:{isDestroyed:() => false,isVisible:() => true,isFocused:() => false,
      setAlwaysOnTop:value => calls.push(['top',value]),
      setIgnoreMouseEvents:value => calls.push(['ignoreMouse',value])},
  });
  vm.runInContext(['showOverlayWhereItBelongs','isExternalSnipToolTitle','keepModalForOtherApp','restorePassiveHudAfterSnip'].map(declaration).join('\n'),sandbox);
  for (const title of ['Previous tab - Google Chrome','Just a moment...','Discord']) {
    sandbox.showOverlayWhereItBelongs(title,{}, {inPoe2:false,inOverlay:false,inTradeWin:false});
  }
  assert.equal(sandbox.modalOrEditInteractive,true);
  assert.equal(sandbox.externalTradeHandoff,true);
  assert.deepEqual(calls,[['top',false],['ignoreMouse',false],['ignoreMouse',false],['ignoreMouse',false]]);
});

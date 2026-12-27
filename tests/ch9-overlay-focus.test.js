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
  auxiliary = false, afterQuery = () => {}, conversion } = {}) {
  const events = [];
  let queries = 0;
  const sandbox = vm.createContext({
    pointInGameWindow, backdropPending: false, focusCheckGen: 1, modalOrEditInteractive: true,
    mainWindow: { isDestroyed: () => false, isFocused: () => focused },
    screen: {
      getCursorScreenPoint: () => cursor,
      screenToDipRect: (_window, rect) => conversion ? conversion(rect) : rect,
    },
    modalFocusAuxiliaryBusy: () => auxiliary,
    winInput: bridge ? { getPoe2WindowBounds: async () => { queries += 1; afterQuery(sandbox); return bounds; } } : {},
    sendToRenderer: (event, data) => events.push({ event, data }),
    setOverlayInteractive: (...args) => events.push({ close: args }),
  });
  vm.runInContext(declaration('dismissOverlayBackdrop'), sandbox);
  return { run: () => vm.runInContext('dismissOverlayBackdrop()', sandbox), events, queries: () => queries };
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
  const eligible = { active: true, auxiliary: false, insideGrace: false, overlayFocused: false, verifiedGame: true };
  assert.equal(canCloseToGame(eligible), true);
  for (const [key, value] of Object.entries({
    active: false, auxiliary: true, insideGrace: true, overlayFocused: true, verifiedGame: null,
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
  assert.equal(publicEdition ? f.events[1].close[2] : f.events[1].close[1].verifiedBackdrop, true);
});

test('outside rect, no bridge, lost focus, busy capture, and stale generation do not hand off', async () => {
  const bounds = { x: -120, y: 100, width: 100, height: 25 };
  for (const options of [
    { bounds, cursor: { x: -19, y: 103 } }, { bounds, bridge: false }, { bounds, focused: false },
    { bounds, auxiliary: true }, { bounds, afterQuery: state => { state.focusCheckGen += 1; } }, { bounds: null },
  ]) {
    const f = mockBackdrop(options);
    assert.equal((await f.run()).ok, false);
    assert.deepEqual(f.events, []);
  }
});

test('external focus disarms game return and keeps the panel visible; actual panel focus restores its stack', () => {
  const calls = [];
  const sandbox = vm.createContext({
    modalOrEditInteractive: true, externalAppBackgrounded: false, externalSnipActive: false,
    returnFocusToPoe2OnClose: true, escapeCheckGen: 0, modalEscapeForegroundAllowed: false,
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
  assert.match(main, /mainWindow\.on\('focus', \(\) => \{\s*restoreFocusedModal\(\)/);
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

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
require('./helpers/isolated-env');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('v1.3.7 UX: Toast stack sits above modal-shell & AI ready popup (z-index >= 9800)', () => {
  const css = read('overlay/renderer/styles.css');
  assert.match(css, /#widget-toastStack[\s\S]{0,60}z-index:\s*9800\s*!important/);
});

test('v1.3.7 UX: Ask AI attachment tray sits directly above composer with Paste Image button & native clipboard fallback', () => {
  const html = read('overlay/renderer/index.html');
  const threadIdx = html.indexOf('id="ask-chat-thread"');
  const attachIdx = html.indexOf('id="ask-attach-bar"');
  const inputRowIdx = html.indexOf('class="ask-input-row"');
  assert.ok(threadIdx > 0 && attachIdx > threadIdx && inputRowIdx > attachIdx, 'ask-attach-bar must sit between ask-chat-thread and ask-input-row');
  assert.match(html, /id="ask-paste-img-btn"/);

  const preload = read('overlay/preload.js');
  assert.match(preload, /readClipboardImage:\s*\(\)\s*=>\s*ipcRenderer\.invoke\('overlay:read-clipboard-image'\)/);

  const mainJs = read('overlay/main.js');
  assert.match(mainJs, /ipcMain\.handle\('overlay:read-clipboard-image'/);

  const appJs = read('overlay/renderer/app.js');
  assert.match(appJs, /document\.addEventListener\('paste'/);
  assert.match(appJs, /attachImageFromNativeClipboard/);
  assert.match(appJs, /ask-coach-attach-clip-btn/);
});

test('v1.3.7 UX: Alt+Tab focus fix uses exact Path of Exile 2 title & disarms focus return on blur/switch', () => {
  const winInput = read('overlay/win-input.js');
  assert.match(winInput, /async isPoe2Focused\(\) \{\s*return Boolean\(await this\.getForegroundPoe2Identity\(\)\);/);
  assert.match(winInput, /_send\('POE_FOREGROUND_ID'\)/);
  const cs = read('overlay/win-helper/Poe2WinHelper.cs');
  assert.match(cs, /Native\.GetForegroundWindow\(\)/);
  assert.match(cs, /Native\.GetWindowThreadProcessId\(hwnd, out pid\)/);
  assert.match(cs, /PathOfExile2\|PathOfExileSteam\|PathOfExile_x64Steam/);
  assert.match(cs, /!IsPoe2SteamInstall\(exePath\)/);
  assert.match(cs, /proc\.MainWindowHandle != hwnd \|\| !string\.Equals\(GetWindowTitle\(hwnd\), "Path of Exile 2", StringComparison\.OrdinalIgnoreCase\)/);

  const mainJs = read('overlay/main.js');
  assert.match(mainJs, /function isPoe2GameTitle\(title\) \{\s*return \/\^path of exile 2\$\/i\.test/);
  assert.match(mainJs, /returnFocusToPoe2OnClose = false;/);
  assert.match(mainJs, /inTransientShell/);
  assert.match(mainJs, /isSnipWindow/);
});

test('v1.3.7 UX: Waystone danger filter evaluates PoE 2 regex patterns safely', () => {
  const { parsePoe2Item, evaluateWaystoneDanger } = require('../hub/item-parser');
  const sampleWaystone = [
    'Item Class: Waystones',
    'Rarity: Rare',
    'Brimstone Path',
    'Waystone (Tier 15)',
    '--------',
    'Waystone Tier: 15',
    '--------',
    'Item Level: 80',
    '--------',
    'Players are cursed with Elemental Weakness',
    'Players have -12% to all Maximum Resistances',
    'Monsters have 25% increased Movement Speed',
  ].join('\n');
  const parsed = parsePoe2Item(sampleWaystone);
  const res = evaluateWaystoneDanger(parsed, ['ele.*weak', 'max.*res', 'temp.*chain']);
  assert.equal(res.isWaystone, true);
  assert.equal(res.dangerous, true);
  assert.equal(res.matches.length, 2);
});

test('v1.3.7 UX: Build Advisor keeps pobLab valid on maxSupportTier change & sends history on askDirect', () => {
  const ba = read('overlay/renderer/build-advisor.js');
  const tierBlock = ba.match(/build-lab-tier-filter[\s\S]{0,620}/);
  assert.ok(tierBlock, 'Expected build-lab-tier-filter handler');
  assert.doesNotMatch(tierBlock[0], /bumpCalcRev\(/, 'Changing support tier filter must not invalidate pobLab');
  assert.match(ba, /history:\s*outboundHistory/);
  assert.match(ba, /customBudgetAmount/);
});

test('v1.3.7 UX: Public overlay footer version stays in sync with package.json', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.match(pkg.version, /^1\.\d+\.\d+$/);
  const html = read('overlay/renderer/index.html');
  assert.ok(html.includes(`PoE2 Companion v${pkg.version}`), `Expected footer to include v${pkg.version}`);
});

test('v1.3.7 Cross-Model Audit Fixes: top-level renderAskCoachChips, itemText chip shape, ReDoS guard, focusCheckGen & preview whisper guard', () => {
  const { parsePoe2Item, evaluateWaystoneDanger } = require('../hub/item-parser');
  const ws = parsePoe2Item('Item Class: Waystones\nRarity: Rare\nTest\nWaystone (Tier 15)\n--------\nWaystone Tier: 15\n--------\nMonsters have 25% increased Movement Speed');
  const res = evaluateWaystoneDanger(ws, ['(a|aa)*b', '(.*a){20}', '[unclosed']);
  assert.equal(res.dangerous, false);
  assert.equal(res.invalidRules.length, 3);

  const appJs = read('overlay/renderer/app.js');
  const renderFnIdx = appJs.indexOf('\nfunction renderAskCoachChips()');
  const initFnIdx = appJs.indexOf('\nasync function init()');
  assert.ok(renderFnIdx > 0 && renderFnIdx < initFnIdx, 'renderAskCoachChips MUST be defined at top-level before init()');
  assert.match(appJs, /itemText:\s*clip/);
  assert.match(appJs, /whisperPreviewMode/);
  assert.match(appJs, /window\.POE2_BUILD_COACH_BRIDGE\.askDirect\(/);

  const mainJs = read('overlay/main.js');
  assert.match(mainJs, /let focusCheckGen = 0;/);
  assert.match(mainJs, /let dialogOpen = false;/);
  assert.match(mainJs, /isTransientWindowsShellTitle/);
});

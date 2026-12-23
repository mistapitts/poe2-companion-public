const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
require('./helpers/isolated-env');

const ROOT = path.resolve(__dirname, '..');
const { readPoe2DialogueLogStatus, vkCodeToKeyLabel } = require('../overlay/verisium-tracker');

test('v1.3.13 F5/F6/F7 instant clipboard chat macro uses native Ctrl+V paste (zero character-by-character typing)', () => {
  const cs = fs.readFileSync(path.join(ROOT, 'overlay', 'win-helper', 'Poe2WinHelper.cs'), 'utf8');
  assert.ok(cs.includes('SendInstantChatCommand'), 'C# helper must implement SendInstantChatCommand');
  assert.ok(cs.includes('WriteClipboardTextWithRetry'), 'C# helper must write & restore clipboard safely');
  assert.ok(cs.includes('GetClipboardSequenceNumber'), 'C# helper must preserve user clipboard via sequence number check');
  assert.ok(cs.includes('VK_RETURN') && cs.includes('VK_V'), 'C# helper must dispatch Enter -> Ctrl+A -> Ctrl+V -> Enter');
  assert.ok(cs.includes('IS_SNIP_ACTIVE') && cs.includes('IsSnipToolProcessActive'), 'C# helper must expose IS_SNIP_ACTIVE for snip cancel recovery');
  assert.ok(cs.includes('case "CHAT":') && cs.includes('SendInstantChatCommand(arg)'), 'C# helper CHAT handler must use SendInstantChatCommand');

  const winInputSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'win-input.js'), 'utf8');
  assert.ok(winInputSrc.includes('isSnipToolActive'), 'win-input.js must expose isSnipToolActive()');
  assert.ok(winInputSrc.includes('IS_SNIP_ACTIVE'), 'win-input.js must support IS_SNIP_ACTIVE');
  assert.ok(winInputSrc.includes("verified-native-helper-required"), "PowerShell fallback must fail closed for native gameplay input");
});

test('v1.3.13 Runeshape Tome snip cancel lock fix, read-only keybind detection & UI copy fix', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'main.js'), 'utf8');
  assert.ok(mainSrc.includes('isSnipToolActive'), 'main.js captureScreenSnipFromUser must check isSnipToolActive');

  assert.equal(vkCodeToKeyLabel(66), 'B');
  assert.equal(vkCodeToKeyLabel(0), null);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-v1313-ini-'));
  try {
    const iniPath = path.join(tmpDir, 'poe2_production_Config.ini');
    const rawIni = [
      '[GENERAL]',
      'user_input_mode=wasd',
      'last_selected_KBM_input_mode=wasd',
      '[UI]',
      'output_all_dialogue_to_chat=false',
      '[WASD_ACTION_KEYS]',
      'use_portal_scroll=66',
      'open_expedition_panel=0',
      '[ACTION_KEYS]',
      'open_expedition_panel=66',
      '',
    ].join('\r\n');
    fs.writeFileSync(iniPath, rawIni, 'utf8');
    const before = fs.readFileSync(iniPath);
    const status = readPoe2DialogueLogStatus({ customPath: iniPath });
    const after = fs.readFileSync(iniPath);
    assert.deepEqual(after, before, 'readPoe2DialogueLogStatus must be 100% read-only byte-for-byte');
    assert.equal(status.runeshapeKeybind.bound, false);
    assert.equal(status.runeshapeKeybind.keyLabel, null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const guideSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'guide.js'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'app.js'), 'utf8');
  assert.ok(guideSrc.includes('Options → UI → Chat'), 'guide.js must say Options → UI → Chat');
  assert.ok(!guideSrc.includes('Options → Interface → Chat'), 'guide.js must not say Options → Interface → Chat');
  assert.ok(appSrc.includes('Options → UI → Chat'), 'app.js must say Options → UI → Chat');
  assert.ok(!appSrc.includes('Options → Interface → Chat'), 'app.js must not say Options → Interface → Chat');
});

test('v1.3.13 Upgrade Shopper purchase options, preserved plans, Boss HUD/Guide dropdowns & Critical Update Banner', () => {
  const advisorSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'build-advisor.js'), 'utf8');
  assert.ok(advisorSrc.includes('Travel to Hideout (Instant Buyout'), 'Must show Instant Buyout under trade links');
  assert.ok(advisorSrc.includes('Direct Whisper Only (In-Person Trade)'), 'Must show Direct Whisper Only under trade links');
  assert.ok(advisorSrc.includes('planOutdatedCharNotice') && advisorSrc.includes('shopper-outdated-banner'), 'Must preserve Shopper plan on same-character updates');

  const kb = JSON.parse(fs.readFileSync(path.join(ROOT, 'kb', 'campaign_zones.json'), 'utf8'));
  const byName = new Map(kb.zones.map((z) => [z.name.toLowerCase(), z]));
  const rudja = byName.get('mawdun mine');
  assert.ok(rudja && Array.isArray(rudja.bossTips?.attacks) && rudja.bossTips.attacks.length >= 3, 'Rudja must have structured attacks[]');
  const mineshaft = byName.get('mineshaft');
  assert.ok(mineshaft && /vorrik/i.test(mineshaft.bossTips?.boss || ''), 'Mineshaft boss must be Vorrik');

  const appSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'app.js'), 'utf8');
  assert.ok(appSrc.includes('bossHudDrawer') && appSrc.includes('renderBossHudDrawerHtml'), 'Public app.js must include collapsible Boss HUD drawer');
  assert.ok(appSrc.includes('CRITICAL UPDATE — Update ASAP') && appSrc.includes('parseCriticalReleaseMeta'), 'Public app.js must support Critical Update banner & reason parsing');

  const html = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'index.html'), 'utf8');
  assert.ok(html.includes('id="update-banner"') && html.includes('id="update-critical-reason"'), 'Public index.html must include Critical Update banner slots');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(html.includes(`PoE2 Companion v${pkg.version}`), 'Public footer must match package.json version');
});

test('v1.3.13 Cross-Model Audit Fixes: HWND_MESSAGE clipboard owner, multi-format restore, snipGen, psapi buyout fix & trusted release URL', () => {
  const cs = fs.readFileSync(path.join(ROOT, 'overlay', 'win-helper', 'Poe2WinHelper.cs'), 'utf8');
  assert.ok(cs.includes('HWND_MESSAGE') && cs.includes('GetClipboardOwnerHwnd'), 'Clipboard write must use a real HWND_MESSAGE owner window');
  assert.ok(cs.includes('SnapshotClipboardFormatsWithRetry') && cs.includes('RestoreClipboardFormatsIfUnchanged'), 'Chat macro must preserve & restore all HGLOBAL clipboard formats');
  assert.ok(cs.includes('ExcludeClipboardContentFromMonitorProcessing') && cs.includes('SleepWithMessagePump(450)'), 'Chat macro must exclude from clipboard history and wait 450ms before restore');
  // Windows 11 draws the region picker inside SnippingTool.exe, which also owns the editor window.
  assert.match(cs, /SnipProcessNames = \{ "ScreenClippingHost", "SnippingTool", "ScreenSketch" \}/);
  assert.match(cs, /pickerOnly \|\| IsSnipOverlayWindow\(hWnd\)/, 'An open Snipping Tool editor must not count as an active snip');

  const winInputSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'win-input.js'), 'utf8');
  assert.ok(winInputSrc.includes("res?.value === 'sent'"), 'sendChatCommand must only return ok:true when helper replies sent');

  const mainSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'main.js'), 'utf8');
  assert.ok(mainSrc.includes('let snipGen = 0') && mainSrc.includes('myGen === snipGen'), 'captureScreenSnipFromUser must use monotonic snipGen');

  const tradeSrc = fs.readFileSync(path.join(ROOT, 'hub', 'trade.js'), 'utf8');
  assert.ok(!tradeSrc.includes("method === 'psapi'"), 'hub/trade.js must NOT misclassify psapi whisper listings as Instant Buyout');

  const appSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'app.js'), 'utf8');
  assert.ok(appSrc.includes('reconcileHudHoverPassthrough') && appSrc.includes('isTrustedPublicReleaseUrl'), 'Public app.js must reconcile HUD hover passthrough and validate release URL host');
});

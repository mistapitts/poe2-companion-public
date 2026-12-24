'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
require('./helpers/isolated-env');

const { WindowsInputBridge } = require('../overlay/win-input');

const HELPER_FILE = path.join(__dirname, '..', 'overlay', 'win-helper', 'Poe2WinHelper.cs');
const HELPER_SOURCE = fs.readFileSync(HELPER_FILE, 'utf8');
const LIMITS = ['FocusBudgetMs', 'CloseBrowserBudgetMs', 'ClosePobQueueBudgetMs', 'CopyBudgetMs'];

// Compiles the helper in memory (no .exe is written) and calls its own rules. No window, key or clipboard is touched.
const CHECKS = `
$ErrorActionPreference = 'Stop'
$source = [IO.File]::ReadAllText($env:RC14_HELPER_SOURCE, [Text.Encoding]::UTF8)
$types = Add-Type -TypeDefinition $source -Language CSharp -PassThru -ReferencedAssemblies 'System.dll', 'System.Core.dll', 'System.Drawing.dll', 'System.Windows.Forms.dll', 'System.Web.Extensions.dll', 'Microsoft.VisualBasic.dll'
$program = $types | Where-Object { $_.FullName -eq 'Poe2WinHelper.Program' }
$flags = [Reflection.BindingFlags]'NonPublic,Public,Static'
$queued = $program.GetField('_currentCommandEnqueuedTimestamp', $flags)
$isStale = $program.GetMethod('IsCurrentCommandStale', $flags)
function Test-Stale([int]$limit, [int]$waitedMs) {
  $queued.SetValue($null, [long]([Diagnostics.Stopwatch]::GetTimestamp() - $waitedMs * [Diagnostics.Stopwatch]::Frequency / 1000))
  $isStale.Invoke($null, @($limit))
}
$result = @{ location = $types[0].Assembly.Location; limits = @{} }
# Verify queued handoffs without reading the desktop or setting focus.
$program.GetField('_focusSession', $flags).SetValue($null, [long]7)
$handoff = $program.GetMethod('IsFocusHandoffAllowed', $flags)
$result.handoff = @('shell', 'game', '123', '456', 'unknown', '') | ForEach-Object {
  $handoff.Invoke($null, @($_.PSObject.BaseObject, [long]7, [uint32]123))
}
$tradeTitle = $program.GetMethod('IsTradeWindowTitle', $flags)
$result.titles = @('Trade - Path of Exile', 'Personal notes - Firefox') | ForEach-Object { $tradeTitle.Invoke($null, @($_.PSObject.BaseObject)) }
$result.popup = $handoff.Invoke($null, @('4242', [long]7, [uint32]4242))
$result.reopened = $handoff.Invoke($null, @('123', [long]6, [uint32]123))
# Feed raw key records directly without registering a window or injecting input.
$watchType = $types | Where-Object { $_.Name -eq 'Poe2ForegroundKeyWatcher' }
$keyType = $types | Where-Object { $_.Name -eq 'RAWKEYBOARD' }
$watcher = $watchType.GetConstructors()[0].Invoke(@($null, $null))
$instance = [Reflection.BindingFlags]'NonPublic,Public,Instance'
$watchType.GetMethod('WatchInventory', $instance).Invoke($watcher, @(66))
$observe = $watchType.GetMethod('ObserveMenuKey', $instance)
function Test-MenuChange([int]$vk, [int]$up = 0, [int]$marker = 0) {
  $key = [Activator]::CreateInstance($keyType)
  $key.VKey = $vk
  $key.Flags = $up
  $key.ExtraInformation = $marker
  $before = $watcher.MenuVersion
  [void]$observe.Invoke($watcher, @($key.PSObject.BaseObject))
  $watcher.MenuVersion -ne $before
}
$result.keys = @((Test-MenuChange 17), (Test-MenuChange 67), (Test-MenuChange 17 1), (Test-MenuChange 67), (Test-MenuChange 67 1), (Test-MenuChange 66), (Test-MenuChange 73), (Test-MenuChange 67 0 0x504F4543), (Test-MenuChange 17), (Test-MenuChange 67), (Test-MenuChange 17 1), (Test-MenuChange 67), (Test-MenuChange 17))
foreach ($name in '${LIMITS.join("', '")}') {
  $limit = [int]$program.GetField($name, $flags).GetRawConstantValue()
  $result.limits[$name] = @{ ms = $limit; early = (Test-Stale $limit ($limit - 250)); late = (Test-Stale $limit ($limit + 1)) }
}

# Random noise hardly compresses, so this full HD picture starts above the limit.
$bmp = New-Object Drawing.Bitmap 1920, 1080, ([Drawing.Imaging.PixelFormat]::Format24bppRgb)
$data = $bmp.LockBits((New-Object Drawing.Rectangle 0, 0, 1920, 1080), 'WriteOnly', $bmp.PixelFormat)
$bytes = New-Object byte[] ($data.Stride * 1080)
(New-Object Random 7).NextBytes($bytes)
[Runtime.InteropServices.Marshal]::Copy($bytes, 0, $data.Scan0, $bytes.Length)
$bmp.UnlockBits($data)
$png = $program.GetMethod('EncodePngWithinLimit', $flags).Invoke($null, [object[]]@($bmp.PSObject.BaseObject, [double]1.0))
$img = [Drawing.Image]::FromStream((New-Object IO.MemoryStream (, [byte[]]$png)))
$result.frame = @{ bytes = $png.Length; width = $img.Width; height = $img.Height }
$result | ConvertTo-Json -Depth 5 -Compress
`;

test('RC14 the Windows helper compiles, drops window commands that waited too long, and keeps screenshots small enough', {
  skip: process.platform === 'win32' ? false : 'Windows only',
}, async () => {
  const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '-'], {
    input: CHECKS, encoding: 'utf8', windowsHide: true, timeout: 90_000, env: { ...process.env, RC14_HELPER_SOURCE: HELPER_FILE },
  });
  assert.equal(run.stderr.trim(), '');
  const result = JSON.parse(run.stdout.trim().split(/\r?\n/).pop());
  assert.equal(result.location, '', 'Nothing may be written to disk');

  assert.deepEqual(result.handoff, [true, true, true, false, false, false]);
  assert.deepEqual(result.titles, [true, false]);
  assert.equal(result.popup, true);
  assert.equal(result.reopened, false);
  assert.deepEqual(result.keys, [false, false, false, true, false, true, true, false, false, false, false, true, false],
    'Ctrl+C and injected copy keep the frame, bare C and both Inventory bindings invalidate it');

  // What the app really waits for each command.
  const waits = {};
  const bridge = new WindowsInputBridge({ spawnImpl() { throw new Error('This test starts no process'); } });
  bridge._send = async (command, _arg, timeoutMs = 1500) => { waits[command] = timeoutMs; return { ok: true, value: '1:1' }; };
  await bridge.focusPoe2();
  await bridge.focusPob();
  await bridge.closeBrowserWindowHandle('100');
  await bridge.closePobByPid(100);
  await bridge.sendCopy();
  assert.deepEqual(Object.keys(waits).sort(), ['CLOSE_BROWSER_HWND', 'CLOSE_POB_PID', 'COPY', 'FOCUS_POB', 'FOCUS_POE', 'POE_FOREGROUND_ID']);

  for (const [name, { early, late }] of Object.entries(result.limits)) assert.deepEqual([early, late], [false, true], name);
  const ms = (name) => result.limits[name].ms;
  assert.ok(ms('FocusBudgetMs') < Math.min(waits.FOCUS_POE, waits.FOCUS_POB));
  assert.ok(ms('CloseBrowserBudgetMs') < waits.CLOSE_BROWSER_HWND);
  assert.ok(ms('ClosePobQueueBudgetMs') + 2500 < waits.CLOSE_POB_PID, 'Closing PoB2 itself may take 2.5 seconds');
  assert.ok(ms('CopyBudgetMs') < waits.COPY);

  assert.ok(result.frame.bytes <= 5 * 1024 * 1024, `${result.frame.bytes} bytes would be refused by the local server`);
  assert.ok(result.frame.width >= 1200 && result.frame.width < 1920, `${result.frame.width} pixels wide`);
});

test('RC14 every command that acts on a window or presses keys checks its age right before it acts', () => {
  const body = (command) => HELPER_SOURCE.split(`case "${command}":`)[1].split(/\n\s{24}case "/)[0];
  const method = (name) => HELPER_SOURCE.split(new RegExp(`static string ${name}\\(`))[1].split(/\n {8}}\r?\n/)[0];
  for (const [what, code, action] of [
    ['FOCUS_POE', body('FOCUS_POE'), 'SetForegroundWindow('],
    ['FOCUS_POB', body('FOCUS_POB'), 'SetForegroundWindow('],
    ['COPY', body('COPY'), 'DispatchCopyChord('],
    ['CLOSE_BROWSER_HWND', method('CloseBrowserWindowHandle'), 'PostMessage('],
    ['CLOSE_POB_PID', method('ClosePobByPid'), 'CloseMainWindow('],
  ]) {
    const checked = code.search(/IsCurrentCommandStale\(/);
    assert.ok(checked >= 0 && checked < code.indexOf(action), what);
  }
});

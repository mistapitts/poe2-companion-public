'use strict';
require('./helpers/isolated-env');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const { computeAutoPauseCropRects, detectPoe2PausedFromOcrText, detectPoe2LeftPanelFromOcrText } = require('../overlay/pause-guard');
const { WindowsInputBridge } = require('../overlay/win-input');
const { KnowledgeBase } = require('../hub/kb');
const { skillTarget, askSnapshot, snapshotText } = require('../overlay/ask-pob');
const { checkCoachTradeOff } = require('../hub/coach-trade-proof');
const { guardAnswer } = require('../hub/ask-mechanics');
const { PatientPob2Engine } = require('./helpers/patient-engine');

// ---------------------------------------------------------------------------
// Part A1: Resolution-independent Auto-Pause crop math
// ---------------------------------------------------------------------------

test('Ch5B-2: computeAutoPauseCropRects stays height-anchored and bounded across 16:9 and ultrawide resolutions', () => {
  assert.equal(computeAutoPauseCropRects(0, 0), null);
  assert.equal(computeAutoPauseCropRects(40, 40), null);
  assert.equal(computeAutoPauseCropRects(NaN, 1080), null);

  const cases = [
    { w: 1920, h: 1080 },
    { w: 2560, h: 1440 },
    { w: 3840, h: 2160 },
    { w: 3440, h: 1440 },
    { w: 5120, h: 1440 },
  ];

  for (const { w, h } of cases) {
    const r = computeAutoPauseCropRects(w, h);
    assert.ok(r, `expected rects for ${w}x${h}`);
    for (const [name, box] of Object.entries(r)) {
      assert.ok(box.x >= 0 && box.y >= 0, `${name} origin non-negative at ${w}x${h}`);
      assert.ok(box.width > 0 && box.height > 0, `${name} size positive at ${w}x${h}`);
      assert.ok(box.x + box.width <= w, `${name} fits width at ${w}x${h}`);
      assert.ok(box.y + box.height <= h, `${name} fits height at ${w}x${h}`);
    }
    // Pause banner stays centered horizontally and excludes bottom combat/loot bar.
    const centerDelta = Math.abs((r.pauseBanner.x + r.pauseBanner.width / 2) - w / 2);
    assert.ok(centerDelta <= 2, `pauseBanner centered at ${w}x${h}`);
    assert.ok(r.pauseBanner.y + r.pauseBanner.height <= Math.round(h * 0.8), `pauseBanner excludes bottom bar at ${w}x${h}`);
    // Left and right panels stay anchored to screen edges and upper third.
    assert.equal(r.leftPanel.x, 0);
    assert.equal(r.rightPanel.x + r.rightPanel.width, w);
    assert.ok(r.leftPanel.height <= Math.round(h * 0.35));
    assert.ok(r.rightPanel.height <= Math.round(h * 0.23));
  }

  // Height-anchored 16:9 reference width means 2560x1440, 3440x1440, and 5120x1440 share the same pauseBanner size.
  const qhd = computeAutoPauseCropRects(2560, 1440);
  const uw21 = computeAutoPauseCropRects(3440, 1440);
  const uw32 = computeAutoPauseCropRects(5120, 1440);
  assert.equal(uw21.pauseBanner.width, qhd.pauseBanner.width);
  assert.equal(uw32.pauseBanner.width, qhd.pauseBanner.width);
});

// ---------------------------------------------------------------------------
// Part A2: win-input.js single-call OCR & focus-handoff fallback caching
// ---------------------------------------------------------------------------

test('Ch5B-2: win-input captureAndOcrPauseScreen handles OK, EMPTY, NOT_POE2_FOREGROUND, invalid coords, and caches UNSUPPORTED', async () => {
  const bridge = new WindowsInputBridge();
  bridge.usingNativeHelper = true;
  bridge.stopping = false;

  const sent = [];
  let nextReply = { ok: true, value: '' };
  bridge._send = async (cmd, arg) => {
    sent.push({ cmd, arg });
    return nextReply;
  };

  const payload = Buffer.from('500,120,240,42\tGAME PAUSED\n-\tRESUME GAME', 'utf8').toString('base64');
  nextReply = { ok: true, value: `CAPTURE_OCR_OK|12345:678|1920x1080|${payload}` };
  const okRes = await bridge.captureAndOcrPauseScreen('12345:678');
  assert.equal(okRes.ok, true);
  assert.equal(okRes.inMemory, true);
  assert.equal(okRes.foregroundIdentity, '12345:678');
  assert.deepEqual(okRes.imageSize, { width: 1920, height: 1080 });
  assert.equal(okRes.ocr.lines.length, 2);
  assert.deepEqual(okRes.ocr.lines[0].bounds, { x: 500, y: 120, width: 240, height: 42 });
  assert.equal(okRes.ocr.lines[1].bounds, null);
  assert.match(okRes.ocr.text, /GAME PAUSED/);

  nextReply = { ok: true, value: 'CAPTURE_OCR_EMPTY|12345:678|2560x1440' };
  const emptyRes = await bridge.captureAndOcrPauseScreen('12345:678');
  assert.equal(emptyRes.ok, true);
  assert.equal(emptyRes.ocr, null);

  nextReply = { ok: true, value: 'NOT_POE2_FOREGROUND' };
  assert.equal((await bridge.captureAndOcrPauseScreen('12345:678')).code, 'NOT_POE2_FOREGROUND');

  nextReply = { ok: true, value: 'OCR_TIMEOUT' };
  assert.equal((await bridge.captureAndOcrPauseScreen('12345:678')).code, 'OCR_TIMEOUT');

  const badBounds = Buffer.from('7600,100,200,40\tGAME PAUSED', 'utf8').toString('base64');
  nextReply = { ok: true, value: `CAPTURE_OCR_OK|12345:678|1920x1080|${badBounds}` };
  assert.equal((await bridge.captureAndOcrPauseScreen('12345:678')).code, 'INVALID_RESPONSE');

  // Older helper returns unknown -> caches _supportsPauseOcr = false so later calls skip IPC.
  const countBefore = sent.length;
  nextReply = { ok: false, value: 'unknown' };
  assert.equal((await bridge.captureAndOcrPauseScreen('12345:678')).code, 'UNSUPPORTED');
  assert.equal((await bridge.captureAndOcrPauseScreen('12345:678')).code, 'UNSUPPORTED');
  assert.equal(sent.length, countBefore + 1);
});

test('Ch5B-2: win-input getFocusHandoffState parses flags and caches UNSUPPORTED', async () => {
  const bridge = new WindowsInputBridge();
  bridge.usingNativeHelper = true;
  bridge.stopping = false;
  let calls = 0;
  let nextReply = { ok: true, value: '1a2b:999|1' };
  bridge._send = async () => {
    calls += 1;
    return nextReply;
  };

  assert.deepEqual(await bridge.getFocusHandoffState('123456'), {
    foregroundHwnd: '0x1a2b',
    foregroundPid: 999,
    wsExNoActivate: true,
  });

  nextReply = { ok: true, value: 'ff:42|0' };
  assert.equal((await bridge.getFocusHandoffState('123456')).wsExNoActivate, false);

  nextReply = { ok: true, value: 'ff:42|-' };
  assert.equal((await bridge.getFocusHandoffState('')).wsExNoActivate, null);

  nextReply = { ok: false, value: 'unknown' };
  assert.equal(await bridge.getFocusHandoffState('123456'), null);
  assert.equal(await bridge.getFocusHandoffState('123456'), null);
  assert.equal(calls, 4);
});

// ---------------------------------------------------------------------------
// Part A3: main.js, preload.js, app.js & Poe2WinHelper.cs invariants
// ---------------------------------------------------------------------------

test('Ch5B-2: overlay main/preload/renderer keep Public 1-frame-clean, pass imageSize, buffer early pause confirmation, and log backdrop hide breadcrumbs without F1 hooks', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'main.js'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'preload.js'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'app.js'), 'utf8');

  assert.match(mainSrc, /computeAutoPauseCropRects/);
  assert.match(mainSrc, /function classifyPauseOcrResult\(ocrResult, \{ pressesEscape = true, imageSize = null \} = \{\}\)/);
  assert.match(mainSrc, /winInput\.captureAndOcrPauseScreen\(identity\)/);
  assert.match(mainSrc, /classifyPauseOcrResult\(direct\.ocr, \{ pressesEscape, imageSize: direct\.imageSize \}\)/);
  // Chief Arbiter ruling: Public Edition stays strictly 1-frame-clean (no 2nd post-pause screenshot).
  assert.doesNotMatch(mainSrc, /const postCap = await winInput\.captureForegroundPoe2Frame/);
  assert.doesNotMatch(mainSrc, /asyncPostPause/);
  assert.match(mainSrc, /recordFocusBreadcrumb\('focus:overlay-show'/);
  assert.match(mainSrc, /recordFocusBreadcrumb\('focus:overlay-hide'/);
  assert.match(mainSrc, /recordFocusBreadcrumb\('focus:return-to-game'/);
  assert.match(mainSrc, /recordFocusBreadcrumb\('focus:price-check-open'/);
  // Astra P3-11: normal backdrop focus handoff logs focus:overlay-hide on visible -> hidden.
  const handoffSlice = mainSrc.slice(mainSrc.indexOf('const shouldRefocusPoe2 ='), mainSrc.indexOf('function setHoverPassthrough('));
  assert.match(handoffSlice, /if \(wasVisible\) \{\s*mainWindow\.hide\(\);\s*recordFocusBreadcrumb\('focus:overlay-hide'\);/s);
  assert.doesNotMatch(mainSrc, /globalShortcut\.register\([^)]*['"]F1['"]/i);
  // Pre-pause safety checks preserved verbatim.
  assert.match(mainSrc, /skipPauseInTown !== false && inSafeZone/);
  assert.match(mainSrc, /if \(pauseState === 'panel-open'\) return \{ paused: false, inSafeZone, reason: 'panel-open' \};/);
  assert.match(mainSrc, /if \(pauseState !== false\) return \{ paused: false, inSafeZone, reason: 'ocr-uncertain' \};/);

  assert.match(preloadSrc, /onPauseConfirmed:\s*\(cb\)\s*=>\s*ipcRenderer\.on\('overlay:pause-confirmed'/);
  assert.match(appSrc, /let activePauseConfirmGen = 0;/);
  assert.match(appSrc, /let pendingPauseConfirm = null;/);
  assert.match(appSrc, /if \(data\.openGen && activePauseConfirmGen && data\.openGen !== activePauseConfirmGen\) return;/);
  assert.match(appSrc, /activePauseConfirmGen = 0;/);
  assert.match(appSrc, /pendingPauseConfirm = null;/);
});

test('Ch5B-2: async post-pause stale-generation guard drops outdated confirmations', async () => {
  let overlayOpenGen = 0;
  let overlayPausedGame = 'maybe';
  const confirmed = [];

  const simulateConfirm = async (myOpenGen, postPaused) => {
    await Promise.resolve();
    if (myOpenGen !== overlayOpenGen || overlayPausedGame !== 'maybe') return;
    if (postPaused === true) {
      overlayPausedGame = true;
      confirmed.push(myOpenGen);
    }
  };

  // Case 1: Matching generation confirms cleanly.
  const gen1 = ++overlayOpenGen;
  await simulateConfirm(gen1, true);
  assert.deepEqual(confirmed, [gen1]);

  // Case 2: Overlay closed/re-triggered before OCR returns -> dropped.
  overlayPausedGame = 'maybe';
  const gen2 = ++overlayOpenGen;
  const pending = simulateConfirm(gen2, true);
  overlayOpenGen += 1; // simulates hideOverlayCompletely() / new trigger
  await pending;
  assert.deepEqual(confirmed, [gen1]);
});

test('Ch5B-2: Poe2WinHelper.cs contains in-memory CAPTURE_PAUSE_OCR, requires all 3 crops (pauseBanner, leftPanel, rightPanel), bounds PrintWindow, and keeps zero Defender regressions', () => {
  const cs = fs.readFileSync(path.join(ROOT, 'overlay', 'win-helper', 'Poe2WinHelper.cs'), 'utf8');
  assert.match(cs, /case "CAPTURE_PAUSE_OCR":/);
  assert.match(cs, /case "FOCUS_HANDOFF_STATE":/);
  assert.match(cs, /bool pauseBannerOk = false;/);
  assert.match(cs, /bool leftPanelOk = false;/);
  assert.match(cs, /bool rightPanelOk = false;/);
  assert.match(cs, /if \(ci == 0\) pauseBannerOk = true;/);
  assert.match(cs, /if \(ci == 1\) leftPanelOk = true;/);
  assert.match(cs, /if \(ci == 2\) rightPanelOk = true;/);
  assert.match(cs, /bool allCropsOk = pauseBannerOk && leftPanelOk && rightPanelOk && attemptedCrops == crops\.Length && succeededCrops == attemptedCrops;/);
  assert.match(cs, /if \(!allCropsOk\) return lastErr;/);
  assert.match(cs, /int bitmapRefs = 2;/);
  assert.match(cs, /Interlocked\.Decrement\(ref bitmapRefs\)/);
  assert.match(cs, /capThread\.Join\(900\)/);
  assert.match(cs, /RecognizePngBytes\(/);
  assert.match(cs, /AsRandomAccessStream/);
  assert.match(cs, /GetWindowLongPtrSafe/);
  assert.match(cs, /WS_EX_NOACTIVATE\s*=\s*0x08000000L/);
  assert.doesNotMatch(cs, /keybd_event/i);
  assert.doesNotMatch(cs, /-WindowStyle\s+Hidden/i);
  assert.doesNotMatch(cs, /poe2-pause-temp/i);
  // Zero unsigned temporary helper binaries tracked in git (and never compile any .exe onto disk).
  if (fs.existsSync(path.join(ROOT, '.git'))) {
    const tracked = execFileSync('git', ['ls-files', 'overlay/win-helper/'], { cwd: ROOT, encoding: 'utf8' });
    assert.doesNotMatch(tracked, /\.exe\b/i);
  }
});

test('Ch5B-2 RC2 (P1-2): spatial chat exclusion keeps GAME PAUSED in chat box uncertain when imageSize is supplied', () => {
  const ocr = {
    text: '[Global] TheLongPlayerName: GAME PAUSED\nGAME PAUSED',
    lines: [
      { text: '[Global] TheLongPlayerName:', bounds: { x: 24, y: 654, width: 310, height: 22 } },
      { text: 'GAME PAUSED', bounds: { x: 340, y: 654, width: 150, height: 22 } },
    ],
  };
  const withSize = detectPoe2PausedFromOcrText(ocr, { imageSize: { width: 1920, height: 1080 } });
  assert.equal(withSize.paused, false);
  assert.equal(withSize.uncertain, true);
  assert.equal(withSize.reason, 'chat-overlap-ambiguous');
  assert.deepEqual(detectPoe2LeftPanelFromOcrText({ text: 'STASH', lines: [{ text: 'STASH', bounds: { x: 100, y: 100, width: 120, height: 28 } }] }, { imageSize: { width: 1920, height: 1080 } }), { open: true, panel: 'stash' });
});

test('Ch5B-2 RC3 (Opus P3-1): win-input keeps helper warm on slow cold OCR and recycles only when liveness probe times out and clipboard is safe', async () => {
  const bridge = new WindowsInputBridge();
  bridge.usingNativeHelper = true;
  bridge.stopping = false;
  let killed = 0;
  let probeReply = { ok: false, value: 'timeout' };
  const fakeProc = { kill: () => { killed += 1; } };
  bridge.proc = fakeProc;
  bridge._send = async (cmd) => (cmd === 'TITLE' ? probeReply : { ok: false, value: 'timeout' });

  // Active clipboard loan -> must NOT probe-kill helper.
  bridge.isBorrowingClipboard = true;
  const busyRes = await bridge.captureAndOcrPauseScreen('12345:678');
  assert.equal(busyRes.code, 'CAPTURE_TIMEOUT');
  assert.equal(killed, 0);
  assert.equal(bridge.proc, fakeProc);

  // Unrestored clipboard backup -> must NOT kill helper.
  bridge.isBorrowingClipboard = false;
  bridge._clipboardUnrestored = true;
  const unrestoredRes = await bridge.captureAndOcrPauseScreen('12345:678');
  assert.equal(unrestoredRes.code, 'CAPTURE_TIMEOUT');
  assert.equal(killed, 0);
  assert.equal(bridge.proc, fakeProc);

  // Slow cold OCR (~1.3s) where liveness probe succeeds -> keep helper warm.
  bridge._clipboardUnrestored = false;
  probeReply = { ok: true, value: 'Path of Exile 2' };
  const warmRes = await bridge.captureAndOcrPauseScreen('12345:678');
  assert.equal(warmRes.code, 'CAPTURE_TIMEOUT');
  assert.equal(killed, 0);
  assert.equal(bridge.proc, fakeProc);

  // Truly wedged helper (both OCR and TITLE probe time out) -> recycle helper.
  probeReply = { ok: false, value: 'timeout' };
  const timeoutRes = await bridge.captureAndOcrPauseScreen('12345:678');
  assert.equal(timeoutRes.code, 'CAPTURE_TIMEOUT');
  assert.equal(killed, 1);
  assert.equal(bridge.proc, null);
  assert.equal(bridge._supportsPauseOcr, undefined);
});

test('Ch5B-2: Poe2WinHelper.cs C# syntax & crop parity (in-memory Add-Type on Windows, no .exe written)', {
  skip: process.platform !== 'win32',
}, () => {
  const csPath = path.join(ROOT, 'overlay', 'win-helper', 'Poe2WinHelper.cs');
  const script = [
    '$ErrorActionPreference = "Stop"',
    `$src = Get-Content -Raw -LiteralPath '${csPath.replace(/'/g, "''")}'`,
    // Compile the full helper source into an in-memory assembly (OutputAssembly omitted -> zero files on disk).
    '$cp = New-Object System.CodeDom.Compiler.CompilerParameters',
    '$cp.GenerateInMemory = $true',
    '$cp.GenerateExecutable = $false',
    '$null = $cp.ReferencedAssemblies.Add("System.dll")',
    '$null = $cp.ReferencedAssemblies.Add("System.Core.dll")',
    '$null = $cp.ReferencedAssemblies.Add("System.Drawing.dll")',
    '$null = $cp.ReferencedAssemblies.Add("System.Windows.Forms.dll")',
    '$null = $cp.ReferencedAssemblies.Add("Microsoft.VisualBasic.dll")',
    '$provider = New-Object Microsoft.CSharp.CSharpCodeProvider',
    '$res = $provider.CompileAssemblyFromSource($cp, $src)',
    'if ($res.Errors.HasErrors) { $res.Errors | ForEach-Object { Write-Error $_.ToString() }; exit 1 }',
    '$asm = $res.CompiledAssembly',
    '$prog = $asm.GetType("Poe2WinHelper.Program")',
    '$m = $prog.GetMethod("ComputeAutoPauseCropRects", [System.Reflection.BindingFlags]"NonPublic,Static")',
    '$out = @()',
    'foreach ($sz in @(@(1920,1080),@(2560,1440),@(3840,2160),@(3440,1440),@(5120,1440))) {',
    '  $rects = $m.Invoke($null, @([int]$sz[0], [int]$sz[1]))',
    '  $out += [pscustomobject]@{',
    '    w = $sz[0]; h = $sz[1]',
    '    pauseBanner = @{ x = $rects[0].X; y = $rects[0].Y; width = $rects[0].Width; height = $rects[0].Height }',
    '    leftPanel   = @{ x = $rects[1].X; y = $rects[1].Y; width = $rects[1].Width; height = $rects[1].Height }',
    '    rightPanel  = @{ x = $rects[2].X; y = $rects[2].Y; width = $rects[2].Width; height = $rects[2].Height }',
    '  }',
    '}',
    '$out | ConvertTo-Json -Depth 4 -Compress',
  ].join('\n');

  const raw = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20000,
  });
  const parsed = JSON.parse(raw.trim());
  assert.equal(parsed.length, 5);
  for (const row of parsed) {
    const js = computeAutoPauseCropRects(row.w, row.h);
    assert.deepEqual(row.pauseBanner, js.pauseBanner, `pauseBanner parity at ${row.w}x${row.h}`);
    assert.deepEqual(row.leftPanel, js.leftPanel, `leftPanel parity at ${row.w}x${row.h}`);
    assert.deepEqual(row.rightPanel, js.rightPanel, `rightPanel parity at ${row.w}x${row.h}`);
  }
});

// ---------------------------------------------------------------------------
// Part B2 (P2-2): Clan Relic "How..." shortcuts in hub/kb.js
// ---------------------------------------------------------------------------

test('Ch5B-2 (P2-2): Clan Relic How questions return drop locations / Medallion Altar while preserving reward & stat queries', () => {
  const kb = new KnowledgeBase(path.join(ROOT, 'kb'));

  const locationQs = [
    'How do I get Sun Clan Relic?',
    'How do I obtain a Sun Clan Relic?',
    'How do I locate the Sun Clan Relic?',
    'How do I find my Kabala Clan Relic?',
    'How do I get the Act 2 Kabala Clan Relic?',
    'How can I get both the Sun and Kabala Clan Relics?',
  ];
  for (const q of locationQs) {
    const hits = kb.selectAutoAnswerHits(q);
    assert.ok(hits.length >= 1, `expected hit for "${q}"`);
    assert.match(hits[0].body, /Keth/i, `missing Keth for "${q}"`);
    assert.match(hits[0].body, /Bone Pits/i, `missing Bone Pits for "${q}"`);
  }

  const useHits = kb.selectAutoAnswerHits('How do I use the Kabala Clan Relic?');
  assert.ok(useHits.length >= 1);
  assert.match(useHits[0].body, /Medallion Altar/i);

  const rewardHits = kb.selectAutoAnswerHits('How do I get the reward from the Sun Clan Relic?');
  assert.ok(rewardHits.length >= 1);
  assert.doesNotMatch(rewardHits[0].body, /Drop locations:/i);
  assert.match(rewardHits[0].body, /Charm Slot/i);

  const howMuchHits = kb.selectAutoAnswerHits('How much life does the Sun Clan Relic reward give?');
  assert.equal(howMuchHits.length, 0, `expected no misfiring offline hit, got ${JSON.stringify(howMuchHits)}`);
});

// ---------------------------------------------------------------------------
// Part B3 (P3-1 + weapon-set): Ask PoB skillTarget extraction
// ---------------------------------------------------------------------------

test('Ch5B-2 (P3-1 + weapon-set): Ask PoB recognizes party/solo/maps named skills, weapon set trailing words, and two-skill pairs', () => {
  const buildEnabled = {
    skills: [
      { enabled: true, activeSkill: { name: 'Spark', enabled: true }, gems: [{ name: 'Spark', isSupport: false, enabled: true }] },
      { enabled: true, activeSkill: { name: 'Arc', enabled: true }, gems: [{ name: 'Arc', isSupport: false, enabled: true }] },
      { enabled: true, activeSkill: { name: 'Comet', enabled: true }, gems: [{ name: 'Comet', isSupport: false, enabled: true }] },
    ],
  };
  const buildArcDisabled = {
    skills: [
      { enabled: true, activeSkill: { name: 'Spark', enabled: true }, gems: [{ name: 'Spark', isSupport: false, enabled: true }] },
      { enabled: true, activeSkill: { name: 'Arc', enabled: false }, gems: [{ name: 'Arc', isSupport: false, enabled: false }] },
    ],
  };

  assert.deepEqual(skillTarget(buildEnabled, 'What is my DPS in a party with Arc?'), { explicit: true, name: 'Arc' });
  assert.deepEqual(skillTarget(buildArcDisabled, 'What is my DPS in a party with Arc?'), { explicit: true, name: undefined });
  assert.deepEqual(skillTarget(buildEnabled, 'What is my DPS running maps with Arc?'), { explicit: true, name: 'Arc' });
  assert.deepEqual(skillTarget(buildEnabled, 'What is my DPS with Arc solo?'), { explicit: true, name: 'Arc' });

  assert.deepEqual(skillTarget(buildEnabled, 'What is my DPS with weapon set 2 against bosses?'), { explicit: false, requestedSet: 2 });
  assert.deepEqual(skillTarget(buildEnabled, 'What is my weapon set 2 DPS right now?'), { explicit: false, requestedSet: 2 });
  assert.deepEqual(skillTarget(buildEnabled, 'What is my DPS when I use weapon set 2?'), { explicit: false, requestedSet: 2 });

  assert.deepEqual(
    skillTarget(buildEnabled, 'What is my DPS from Spark and Comet on weapon set 2?'),
    { explicit: true, names: ['Spark', 'Comet'], requestedSet: 2 },
  );
  assert.deepEqual(
    skillTarget(buildEnabled, 'What is my DPS from Spark and Comet against bosses?'),
    { explicit: true, names: ['Spark', 'Comet'] },
  );
  assert.deepEqual(
    skillTarget(buildEnabled, 'What is my DPS from Spark and Comet on weapon set 1?'),
    { explicit: true, names: ['Spark', 'Comet'], requestedSet: 1 },
  );
});

test('Ch5B-2 RC2 (P2-5 & P2-6): askSnapshot honors requestedSet and two-skill names queries', async () => {
  const build = {
    characterName: 'SetHero',
    rawXml: '<PathOfBuilding2/>',
    skills: [
      { index: 1, enabled: true, weaponSets: [1, 3], activeSkill: { name: 'Spark', enabled: true }, gems: [{ name: 'Spark', isSupport: false, enabled: true }] },
      { index: 2, enabled: true, weaponSets: [2, 3], activeSkill: { name: 'Arc', enabled: true }, gems: [{ name: 'Arc', isSupport: false, enabled: true }] },
      { index: 3, enabled: true, weaponSets: [2, 3], activeSkill: { name: 'Comet', enabled: true }, gems: [{ name: 'Comet', isSupport: false, enabled: true }] },
    ],
  };
  const calls = [];
  const deps = {
    getConfig: () => ({ askAiUsePob: true, slimMode: false }),
    loadBuild: () => build,
    getBuildSettings: () => ({}),
    engine: {
      getAvailability: () => ({ available: true }),
      queryPobData: async (_xml, opts) => {
        calls.push(opts);
        if (opts.exactSkill === 'Spark') return { ok: true, measuredSkill: 'Spark', stats: { combinedDps: 108.5 } };
        if (opts.exactSkill === 'Arc') return { ok: true, measuredSkill: 'Arc', stats: { combinedDps: 329.5 } };
        if (opts.exactSkill === 'Comet') return { ok: true, measuredSkill: 'Comet', stats: { combinedDps: 240.1 } };
        if (opts.selectedSkillGroups?.[0] === 2) return { ok: true, stats: { combinedDps: 329.5 } };
        return { ok: true, stats: { combinedDps: 108.5 } };
      },
    },
  };

  const set2 = await askSnapshot({ question: 'What is my DPS with weapon set 2?', characterName: 'SetHero' }, deps);
  assert.equal(set2.combinedDps, 329.5);
  assert.equal(set2.requestedWeaponSet, 2);
  assert.equal(set2.activeWeaponSet, 2);
  assert.equal(set2.scenarioNote, undefined);
  assert.equal(calls.at(-1).weaponSet, 2);
  assert.deepEqual(calls.at(-1).selectedSkillGroups, [2]);
  assert.match(snapshotText(set2), /Weapon set: 2/);

  // Single-skill on requested weapon set must not emit a false scenarioNote.
  const arcSet2 = await askSnapshot({ question: 'What is my Arc DPS with weapon set 2?', characterName: 'SetHero' }, deps);
  assert.equal(arcSet2.requestedWeaponSet, 2);
  assert.equal(arcSet2.activeWeaponSet, 2);
  assert.equal(arcSet2.scenarioNote, undefined);
  assert.equal(calls.at(-1).weaponSet, 2);
  assert.match(snapshotText(arcSet2), /Weapon set: 2/);

  // Confirm pob-engine.js forwards validated weaponSet (1-3) into QUERY_POB.
  const engineSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'pob-engine.js'), 'utf8');
  assert.match(engineSrc, /weaponSet:\s*Number\(req\.weaponSet\)/);

  const pairCallsBefore = calls.length;
  const pair = await askSnapshot({ question: 'What is my DPS from Spark and Comet on weapon set 2?', characterName: 'SetHero' }, deps);
  assert.equal(calls.length, pairCallsBefore + 1);
  assert.deepEqual(pair.perSkill, [
    { skillName: 'Comet', metricLabel: 'DPS', dps: 240.1 },
    { skillName: 'Spark', unavailableReason: 'not enabled on weapon set 2' },
  ]);
  assert.equal(pair.requestedWeaponSet, 2);
  assert.equal(snapshotText(pair), 'Comet DPS: 240.1; Spark: not enabled on weapon set 2 (weapon set 2)');
});

// ---------------------------------------------------------------------------
// Part B4 (P3-3): Must Keep phrasing in hub/coach-trade-proof.js
// ---------------------------------------------------------------------------

test('Ch5B-2 (P3-3): Must Keep protects possessive, keep using ... for clear, CoC-Comet, and genuine possessive gem names', () => {
  const build = {
    skills: [
      { activeSkill: 'Arc', enabled: true, supports: [] },
      { activeSkill: 'Comet', enabled: true, supports: [] },
      { activeSkill: "Sniper's Mark", enabled: true, supports: [] },
      { activeSkill: "Assassin's Mark", enabled: true, supports: [] },
      { activeSkill: "Alchemist's Boon", enabled: true, supports: [] },
      { activeSkill: "Wind Serpent's Fury", enabled: true, supports: [] },
      { activeSkill: "Viper's Bite", enabled: true, supports: [] },
    ],
  };

  const r1 = checkCoachTradeOff({
    question: 'How can I improve my build?',
    answer: 'Remove Arc to save spirit.',
    memory: 'Player Goals:\nMust keep: Arc\'s damage\nQuestion: How can I improve my build?',
    build,
  });
  assert.equal(r1.blocked, true, `expected Must keep block for Arc's damage, got ${JSON.stringify(r1)}`);
  assert.match(r1.caveat, /Arc/i);
  assert.match(r1.caveat, /Must Keep/i);

  const rCurly = checkCoachTradeOff({
    question: 'How can I improve my build?',
    answer: 'Remove Arc to save spirit.',
    memory: 'Player Goals:\nMust keep: Arc’s DPS\nQuestion: How can I improve my build?',
    build,
  });
  assert.equal(rCurly.blocked, true, `expected Must keep block for Arc’s DPS, got ${JSON.stringify(rCurly)}`);

  const r2 = checkCoachTradeOff({
    question: 'How can I improve my build?',
    answer: 'Drop Arc for a different skill.',
    memory: 'Player Goals:\nMust keep: keep using Arc for clear\nQuestion: How can I improve my build?',
    build,
  });
  assert.equal(r2.blocked, true, `expected Must keep block for keep using Arc for clear, got ${JSON.stringify(r2)}`);
  assert.match(r2.caveat, /Arc/i);
  assert.match(r2.caveat, /Must Keep/i);

  const r3 = checkCoachTradeOff({
    question: 'How can I improve my build?',
    answer: 'Remove Comet from your setup.',
    memory: 'Player Goals:\nMust keep: CoC-Comet\nQuestion: How can I improve my build?',
    build,
  });
  assert.equal(r3.blocked, true, `expected Must keep block for CoC-Comet, got ${JSON.stringify(r3)}`);
  assert.match(r3.caveat, /Comet/i);
  assert.match(r3.caveat, /Must Keep/i);

  for (const gem of ["Sniper's Mark", "Assassin's Mark", "Alchemist's Boon", "Wind Serpent's Fury", "Viper's Bite"]) {
    const res = checkCoachTradeOff({
      question: 'How can I improve my build?',
      answer: `Remove ${gem} from your setup.`,
      memory: `Player Goals:\nMust keep: ${gem}\nQuestion: How can I improve my build?`,
      build: { skills: [{ activeSkill: gem, enabled: true, supports: [] }] },
    });
    assert.equal(res.blocked, true, `expected Must keep block for ${gem}, got ${JSON.stringify(res)}`);
    assert.equal(res.code, 'PROTECTED_SKILL');
    assert.match(res.caveat, /Must Keep/i);
  }

  for (const phrase of [
    "Arc's cast speed",
    'Arc’s chain count',
    "Arc's boss damage",
    'I want to keep using Arc for clear',
  ]) {
    const res = checkCoachTradeOff({
      question: 'How can I improve my build?',
      answer: 'Remove Arc from your setup.',
      memory: `Player Goals:\nMust keep: ${phrase}\nQuestion: How can I improve my build?`,
      build: { skills: [] },
    });
    assert.equal(res.blocked, true, `expected Must keep block for "${phrase}", got ${JSON.stringify(res)}`);
    assert.equal(res.code, 'PROTECTED_SKILL');
    assert.match(res.caveat, /Must Keep/i);
  }
  const cometFreeze = checkCoachTradeOff({
    question: 'How can I improve my build?',
    answer: 'Remove Comet from your setup.',
    memory: "Player Goals:\nMust keep: Comet's freeze\nQuestion: How can I improve my build?",
    build: { skills: [] },
  });
  assert.equal(cometFreeze.blocked, true);
  assert.equal(cometFreeze.code, 'PROTECTED_SKILL');
  assert.match(cometFreeze.caveat, /Must Keep/i);
});

// ---------------------------------------------------------------------------
// Part B5: Sanctification negative-Unique precision in hub/ask-mechanics.js
// ---------------------------------------------------------------------------

test('Ch5B-2: Sanctification guard warns on contradictory Unique claim and stays quiet on clean negative statements', () => {
  for (const badLine of [
    "Unique items can't be crafted normally, but this omen works on them.",
    'It normally needs a Rare, but this omen works on Rare and Unique items.',
    'It normally needs a Rare, but this omen works on Rare and Magic items.',
    "Unique items can't be crafted normally, but this omen works on both.",
    'It normally needs a Rare, but this omen works on all items.',
  ]) {
    const warnReply = guardAnswer(
      { answer: badLine, summary: 'Use it.' },
      'Can I use Omen of Sanctification on my Unique bow?',
      '',
    );
    assert.match(warnReply.summary, /Do not use the Omen/i, `expected warning for "${badLine}"`);
  }

  for (const safeLine of [
    "Rare items only. Unique items aren't eligible.",
    "Unique items aren't supported.",
    'A Unique item cannot be sanctified.',
    'Omen of Sanctification does not work on Unique items, but this omen works on Rare items.',
    "Unique items aren't eligible, but this omen works on Rare items.",
  ]) {
    const res = guardAnswer(
      { answer: safeLine, summary: safeLine },
      'Can I use Omen of Sanctification on a Unique item?',
      '',
    );
    assert.doesNotMatch(res.answer || '', /Do not use the Omen/i, `unexpected warning for "${safeLine}"`);
    assert.equal(res.summary, safeLine, `summary overwritten for "${safeLine}"`);
  }
});

// ---------------------------------------------------------------------------
// Part B1 (P2-1 & P3-2): Real headless PoB2 tests on PC 2 Windows
// ---------------------------------------------------------------------------

const makePobXml = (groups, { level = 70 } = {}) => `<PathOfBuilding2>
  <Build level="${level}" className="Witch" ascendClassName="None" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" nodes=""/></Tree>
  <Items activeItemSet="1"><ItemSet id="1"/></Items>
  <Skills activeSkillSet="1"><SkillSet id="1">${groups.map((g) => `<Skill enabled="${g.enabled === false ? 'false' : 'true'}" mainActiveSkill="1">${g.gems.map(([name, lv = 20, enabled = true]) => `<Gem nameSpec="${name}" level="${lv}" quality="0" enabled="${enabled ? 'true' : 'false'}"/>`).join('')}</Skill>`).join('')}</SkillSet></Skills>
</PathOfBuilding2>`;

test('Ch5B-2 (P2-1 & P3-2): real PoB2 handles combined trigger labels, (group N), and never leaks enabled DPS onto a disabled gem', {
  timeout: 180000,
}, async (t) => {
  if (process.platform !== 'win32') return t.skip('Headless PoB2 requires Windows.');
  const worker = new PatientPob2Engine();
  if (!worker.getAvailability().available) return t.skip('Local offline PoB2 fixture unavailable.');
  t.after(() => worker.stop());

  const fixtureXml = makePobXml([
    { gems: [['Spark', 20, true]] },
    { gems: [['Arc', 20, true]] },
    { gems: [['Cast on Critical', 20, true], ['Comet', 20, true], ['Arc', 20, true]] },
  ]);

  const rCombinedSel = await worker.queryPobData(fixtureXml, {
    characterName: 'Ch5bTest',
    queryType: 'skills',
    query: '',
    selectedSkillGroups: ['Cast on Critical → Comet, Arc'],
  });
  assert.equal(rCombinedSel.ok, true, JSON.stringify(rCombinedSel));
  assert.ok(rCombinedSel.skills.length >= 1, 'combined trigger label in selectedSkillGroups returned empty');
  assert.equal(rCombinedSel.skills[0].socketGroupIndex, 3);

  const rCombinedBoth = await worker.queryPobData(fixtureXml, {
    characterName: 'Ch5bTest',
    queryType: 'skills',
    query: 'Cast on Critical → Comet, Arc',
    selectedSkillGroups: ['Cast on Critical → Comet, Arc'],
  });
  assert.equal(rCombinedBoth.ok, true, JSON.stringify(rCombinedBoth));
  const namesBoth = rCombinedBoth.skills.map((s) => s.activeSkill).sort();
  assert.ok(namesBoth.includes('Comet') && namesBoth.includes('Arc'), `expected Comet & Arc, got ${JSON.stringify(namesBoth)}`);

  const rCometSel = await worker.queryPobData(fixtureXml, {
    characterName: 'Ch5bTest',
    queryType: 'skills',
    query: 'Comet',
    selectedSkillGroups: ['Cast on Critical -> Comet, Arc'],
  });
  assert.equal(rCometSel.ok, true, JSON.stringify(rCometSel));
  assert.ok(rCometSel.skills.some((s) => s.activeSkill === 'Comet'), `expected Comet, got ${JSON.stringify(rCometSel.skills)}`);

  const rGroupSuffix = await worker.queryPobData(fixtureXml, {
    characterName: 'Ch5bTest',
    queryType: 'skills',
    query: '',
    selectedSkillGroups: ['Arc (group 2)'],
  });
  assert.equal(rGroupSuffix.ok, true, JSON.stringify(rGroupSuffix));
  assert.ok(rGroupSuffix.skills.some((s) => s.activeSkill === 'Arc'), `expected Arc from (group 2), got ${JSON.stringify(rGroupSuffix.skills)}`);
  assert.ok(rGroupSuffix.skills.every((s) => s.socketGroupIndex === 2), `expected ONLY group 2, got ${JSON.stringify(rGroupSuffix.skills)}`);

  const rGroupBoth = await worker.queryPobData(fixtureXml, {
    characterName: 'Ch5bTest',
    queryType: 'skills',
    query: 'Arc (group 2)',
    selectedSkillGroups: ['Arc (group 2)'],
  });
  assert.equal(rGroupBoth.ok, true, JSON.stringify(rGroupBoth));
  assert.equal(rGroupBoth.skills.length, 1, `expected single Arc group 2 row, got ${JSON.stringify(rGroupBoth.skills)}`);
  assert.equal(rGroupBoth.skills[0].socketGroupIndex, 2);

  for (const qLabel of ['Cast on Critical → Comet, Arc (group 3)', 'Cast on Critical -> Comet, Arc (group 3)']) {
    const rTrigGroup = await worker.queryPobData(fixtureXml, {
      characterName: 'Ch5bTest',
      queryType: 'skills',
      query: qLabel,
    });
    assert.equal(rTrigGroup.ok, true, JSON.stringify(rTrigGroup));
    const names = rTrigGroup.skills.map((s) => s.activeSkill).sort();
    assert.ok(names.includes('Comet') && names.includes('Arc'), `expected Comet & Arc for "${qLabel}", got ${JSON.stringify(names)}`);
    assert.ok(rTrigGroup.skills.every((s) => s.socketGroupIndex === 3), `expected ONLY group 3 for "${qLabel}", got ${JSON.stringify(rTrigGroup.skills)}`);
  }

  const dupArcXml = makePobXml([
    { gems: [['Spark', 20, true]] },
    { gems: [['Arc', 5, true]] },
    { gems: [['Arc', 20, true]] },
  ]);
  const rGroup3Stats = await worker.queryPobData(dupArcXml, {
    characterName: 'Ch5bDupArc',
    queryType: 'stats',
    exactSkill: 'Arc (group 3)',
  });
  assert.equal(rGroup3Stats.ok, true, JSON.stringify(rGroup3Stats));
  const rGroup2Stats = await worker.queryPobData(dupArcXml, {
    characterName: 'Ch5bDupArc',
    queryType: 'stats',
    exactSkill: 'Arc (group 2)',
  });
  assert.equal(rGroup2Stats.ok, true, JSON.stringify(rGroup2Stats));
  assert.ok(rGroup3Stats.stats.combinedDps > rGroup2Stats.stats.combinedDps, 'group 3 Arc (lv20) must exceed group 2 Arc (lv5)');

  // P3-2: Disabled Arc beside enabled Spark must NEVER return Spark's DPS under Arc's name.
  const disabledArcXml = makePobXml([
    { gems: [['Arc', 20, false], ['Spark', 20, true]] },
  ]);
  const rDisabledArc = await worker.queryPobData(disabledArcXml, {
    characterName: 'Ch5bDisabledArc',
    queryType: 'skills',
    query: 'Arc',
  });
  assert.equal(rDisabledArc.ok, true, JSON.stringify(rDisabledArc));
  assert.ok(rDisabledArc.skills.length >= 1);
  const arcRow = rDisabledArc.skills.find((s) => s.activeSkill === 'Arc');
  assert.ok(arcRow, `expected Arc row, got ${JSON.stringify(rDisabledArc.skills)}`);
  assert.equal(arcRow.enabled, false, `disabled Arc must report enabled:false, got ${JSON.stringify(arcRow)}`);
  assert.equal(arcRow.dps, 0, `disabled Arc must not carry Spark DPS, got ${JSON.stringify(arcRow)}`);
  assert.equal(arcRow.measuredSkill, 'Arc', `disabled Arc must not report measuredSkill=Spark, got ${JSON.stringify(arcRow)}`);
});

test('Ch5B-2 RC3 (Opus P2-1 / Astra P2-1): real PoB2 askSnapshot computes weapon set 2 DPS for unnamed, single-skill, and two-skill queries', {
  timeout: 180000,
}, async (t) => {
  if (process.platform !== 'win32') return t.skip('Headless PoB2 requires Windows.');
  const worker = new PatientPob2Engine();
  if (!worker.getAvailability().available) return t.skip('Local offline PoB2 fixture unavailable.');
  t.after(() => worker.stop());

  const wsXml = `<PathOfBuilding2>
  <Build level="70" className="Witch" ascendClassName="None" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" nodes=""/></Tree>
  <Items activeItemSet="1">
    <Item id="1">Rarity: Rare
Basic Wand
Attuned Wand
Item Level: 70
</Item>
    <Item id="2">Rarity: Rare
Strong Wand
Attuned Wand
Item Level: 70
100% increased Spell Damage
</Item>
    <ItemSet id="1" weaponSet="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Weapon 1 Swap" itemId="2"/>
    </ItemSet>
  </Items>
  <Skills activeSkillSet="1"><SkillSet id="1">
    <Skill enabled="true" mainActiveSkill="1" set1="true" set2="false"><Gem nameSpec="Spark" level="20" quality="0" enabled="true"/></Skill>
    <Skill enabled="true" mainActiveSkill="1" set1="false" set2="true"><Gem nameSpec="Arc" level="20" quality="0" enabled="true"/></Skill>
    <Skill enabled="true" mainActiveSkill="1" set1="true" set2="true"><Gem nameSpec="Comet" level="20" quality="0" enabled="true"/></Skill>
  </SkillSet></Skills>
</PathOfBuilding2>`;
  const deps = {
    getConfig: () => ({ askAiUsePob: true, slimMode: false }),
    loadBuild: () => ({ characterName: 'WsHero', rawXml: wsXml }),
    getBuildSettings: () => ({}),
    engine: worker,
  };

  const set1Comet = await askSnapshot({ question: 'What is my Comet DPS with weapon set 1?', characterName: 'WsHero' }, deps);
  const set2Comet = await askSnapshot({ question: 'What is my Comet DPS with weapon set 2?', characterName: 'WsHero' }, deps);
  assert.ok(set2Comet.combinedDps > set1Comet.combinedDps, `expected set 2 Comet DPS (${set2Comet.combinedDps}) > set 1 (${set1Comet.combinedDps})`);
  assert.equal(set2Comet.activeWeaponSet, 2);
  assert.equal(set2Comet.scenarioNote, undefined);

  const unnamedSet2 = await askSnapshot({ question: 'What is my DPS with weapon set 2?', characterName: 'WsHero' }, deps);
  const set1Default = await askSnapshot({ question: 'What is my DPS with weapon set 1?', characterName: 'WsHero' }, deps);
  assert.notEqual(unnamedSet2.combinedDps, set1Default.combinedDps, 'unnamed weapon set 2 DPS must differ from set 1');
  assert.equal(unnamedSet2.activeWeaponSet, 2);
  assert.equal(unnamedSet2.scenarioNote, undefined);

  const pairSet2 = await askSnapshot({ question: 'What is my DPS from Arc and Comet on weapon set 2?', characterName: 'WsHero' }, deps);
  assert.equal(pairSet2.requestedWeaponSet, 2);
  assert.equal(pairSet2.perSkill.length, 2);
  const cometEntry = pairSet2.perSkill.find((row) => row.skillName === 'Comet');
  assert.ok(cometEntry && (cometEntry.dps ?? cometEntry.averageDamage) > (set1Comet.combinedDps), `expected set 2 Comet in pair >= set 2 solo, got ${JSON.stringify(pairSet2)}`);
});

// ---------------------------------------------------------------------------
// Part C: Version bump consistency (1.3.35)
// ---------------------------------------------------------------------------

test('Ch5B-2: Public edition version references stay synced and include 1.3.35', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  const changelog = JSON.parse(fs.readFileSync(path.join(ROOT, 'hub', 'changelog.json'), 'utf8'));
  const notices = fs.readFileSync(path.join(ROOT, 'THIRD_PARTY_NOTICES.txt'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'index.html'), 'utf8');
  const escVer = pkg.version.replace(/\./g, '\\.');

  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(changelog.latestVersion, pkg.version);
  assert.equal(changelog.releases[0].version, pkg.version);
  assert.ok(changelog.releases.some((r) => r.version === '1.3.35'));
  assert.match(notices, new RegExp(`^PoE2 Companion Public Edition ${escVer}`, 'm'));
  assert.match(html, new RegExp(`PoE2 Companion v${escVer}`));
});

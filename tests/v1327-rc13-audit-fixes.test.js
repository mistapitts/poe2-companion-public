'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
require('./helpers/isolated-env');

const ROOT = path.resolve(__dirname, '..');

const { verifyBinarySignature, verifyPortableZip } = require('../scripts/verify-dist-signatures');
const {
  parsePobXml,
  resolveTradeStatFilter,
  buildUpgradeTradeQuery,
  parseBudgetToTradeCap,
  normalizeShoppingItemPrice,
} = require('../hub/pob-parser');
const { roundPrice, CurrencyRatesClient } = require('../hub/currency');
const { Poe2TradeClient } = require('../hub/trade');
const {
  offlineMemoryOps,
  isForbiddenCiLifeProse,
  isValidCoachSimRequest,
  scanOuterJsonEnvelope,
} = require('../hub/ai');
const { KnowledgeBase } = require('../hub/kb');
const { AgentInboxManager } = require('../hub/agent-inbox');
const { createLocalHubServer } = require('../hub/server');
const { DiagnosticLogRecorder, redactSecretStrings } = require('../overlay/diagnostic-log');
const { writeOrMergeBuildFile } = require('../overlay/build-planner-export');
const { isCharacterSelectOrLoginBoundary, scanClientLogForVerisium } = require('../overlay/verisium-tracker');
const { ClientLogWatcher } = require('../overlay/client-log');
const { Pob2Bridge } = require('../overlay/pob-bridge');
const { WindowsInputBridge } = require('../overlay/win-input');
const { TradeBrowserManager } = require('../overlay/trade-browser');

test('RC13 P1-2 / Sol P1-15: real verifyBinarySignature passes on signed Windows system binary and rejects unsigned file', () => {
  if (process.platform !== 'win32') return;
  const kernel32 = 'C:\\Windows\\System32\\kernel32.dll';
  assert.ok(fs.existsSync(kernel32), 'Expected Windows System32 kernel32.dll');
  const signedSummary = verifyBinarySignature(kernel32);
  assert.match(String(signedSummary), /STATUS=Valid/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-rc13-sig-'));
  try {
    const unsignedExe = path.join(tmpDir, 'unsigned.exe');
    fs.writeFileSync(unsignedExe, 'not a signed PE binary', 'utf8');
    assert.throws(() => verifyBinarySignature(unsignedExe));
    assert.throws(() => verifyPortableZip(unsignedExe, tmpDir), /not a \.zip archive/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('RC13 P1-1: build-advisor sends object _atomicPatch and main.js rejects non-object _atomicPatch & sparse overwrites', () => {
  const advisorSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'build-advisor.js'), 'utf8');
  assert.ok(!/_atomicPatch\s*:\s*true\b/.test(advisorSrc), 'build-advisor.js must NEVER send boolean _atomicPatch: true');
  assert.match(advisorSrc, /_atomicPatch:\s*\{\s*targetBuildInput:/, 'build-advisor.js must send object-valued _atomicPatch');

  const mainSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'main.js'), 'utf8');
  assert.match(mainSrc, /Object\.prototype\.hasOwnProperty\.call\(build,\s*'_atomicPatch'\)/);
  assert.match(mainSrc, /if \(k\.startsWith\('_'\)\) delete toSave\[k\];/);
  assert.match(mainSrc, /Refused to overwrite saved build with an incomplete build payload/);
  assert.match(mainSrc, /overrideCharacterName:\s*preservedCharName/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-rc13-atomic-'));
  try {
    const bridge = new Pob2Bridge({ userDataDir: tmpDir });
    const fullBuild = {
      characterName: 'ArcRanger',
      parserVersion: 999,
      level: 85,
      className: 'Ranger',
      rawXml: '<PathOfBuilding2><Build level="85" className="Ranger" characterName="ArcRanger"/></PathOfBuilding2>',
      equipped: { Boots: { name: 'Fast Greaves', baseType: 'Greaves' } },
      skills: [{ activeSkill: { name: 'Lightning Arrow' }, supports: [], enabled: true }],
    };
    bridge.saveBuild(fullBuild);
    const before = bridge.loadSavedBuild('ArcRanger');
    assert.ok(before.rawXml && before.equipped.Boots);

    const patchRes = bridge.updateBuildFields('ArcRanger', {
      targetBuildInput: 'https://pobb.in/example',
      targetBuildLabel: 'Example Guide',
    }, { expectedSaveRev: before.saveRev });
    assert.equal(patchRes.ok, true);
    const after = bridge.loadSavedBuild('ArcRanger');
    assert.equal(after.rawXml, fullBuild.rawXml);
    assert.equal(after.equipped.Boots.name, 'Fast Greaves');
    assert.equal(after.targetBuildLabel, 'Example Guide');
    assert.equal(after._atomicPatch, undefined);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('RC13 Sol P1-2, P1-3, P1-4, P1-5: paste/guided completion comparison, side-effect-free parse-code, migration char preservation, identity loss reset', () => {
  const advisorSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'build-advisor.js'), 'utf8');
  assert.match(advisorSrc, /const memory = await api\.pobLoadMemory\(build\.characterName\);\s*if \(savedBuildLoadSeq !== loadSeq\) return false;/);
  assert.equal(advisorSrc.match(/if \(!\(await adoptImportedBuild\(/g).length, 2, 'paste and guided import must both stop when another build took over');
  assert.ok(!advisorSrc.includes('bState.build !== res.build'));
  assert.ok(!advisorSrc.includes('bState.build !== data.build'));
  assert.match(advisorSrc, /onCharacterChanged\(ch\)\s*\{\s*const nextName = String\(ch\?\.name \|\| ''\)\.trim\(\);\s*if \(!nextName\)\s*\{[\s\S]{0,400}clearCurrentBuild\(\)/);

  const mainSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'main.js'), 'utf8');
  const parseBlock = mainSrc.match(/ipcMain\.handle\('pob:parse-code'[\s\S]*?\n\s*\}\);/);
  assert.ok(parseBlock, 'Expected pob:parse-code handler');
  assert.ok(!parseBlock[0].includes('pobBridge.saveBuild'), 'pob:parse-code must be side-effect-free');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-rc13-mig-'));
  try {
    const bridge = new Pob2Bridge({ userDataDir: tmpDir });
    bridge.saveBuild({
      characterName: 'OtherHero',
      level: 95,
      className: 'Witch',
      rawXml: '<PathOfBuilding2><Build level="95" className="Witch" characterName="OtherHero"/></PathOfBuilding2>',
    });
    const legacyPath = path.join(bridge.buildsDir, 'firsthero.json');
    fs.writeFileSync(legacyPath, JSON.stringify({
      characterName: 'FirstHero',
      parserVersion: 0,
      rawXml: '<PathOfBuilding2><Build level="40" className="Warrior" characterName="OtherHero"/></PathOfBuilding2>',
    }), 'utf8');
    const migrated = bridge.loadSavedBuild('FirstHero');
    assert.equal(migrated.characterName, 'FirstHero');
    const intactOther = bridge.loadSavedBuild('OtherHero');
    assert.equal(intactOther.characterName, 'OtherHero');
    assert.equal(intactOther.level, 95);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('RC13 P2-3 / Sol P1-6, P1-7, P1-8: unified login/logout boundary, split-chunk streaming, and post-boundary zone dispatch', async () => {
  assert.equal(isCharacterSelectOrLoginBoundary('2026/12/22 10:00:00 12345 [INFO Client 1] Connecting to login server'), true);
  assert.equal(isCharacterSelectOrLoginBoundary('2026/12/22 10:00:01 12346 [INFO Client 1] Async connecting to lon01.login.pathofexile2.com:21269'), true);
  assert.equal(isCharacterSelectOrLoginBoundary('2026/12/22 10:00:01 12346 [DEBUG Client 1] Got Instance Details from login server'), false, 'The game writes this on every area change');
  assert.equal(isCharacterSelectOrLoginBoundary('2026/12/22 10:00:02 12347 [INFO Client 1] Abnormal disconnect: An unexpected disconnection occurred.'), true);
  assert.equal(isCharacterSelectOrLoginBoundary('2026/12/22 10:00:03 12348 [INFO Client 1] [SCENE] Set Source [Login]'), true);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-rc13-log-'));
  try {
    const logPath = path.join(tmpDir, 'Client.txt');
    const lines = [
      '2026/12/22 10:00:00 100 [INFO Client 1] : HeroOne (Ranger) is now level 12',
      '2026/12/22 10:00:01 101 [INFO Client 1] : You have entered Clearfell.',
      '2026/12/22 10:00:02 102 [INFO Client 1] Connecting to login server',
      '2026/12/22 10:00:03 103 [INFO Client 1] : You have entered The Grim Tangle.',
      "2026/12/22 10:00:04 104 [INFO Client 1] Farrow: These inscriptions... I've never laid eyes on them before.",
    ];
    fs.writeFileSync(logPath, lines.filter((l) => !l.includes('login server')).join('\r\n') + '\r\n', 'utf8');
    const sameSession = await scanClientLogForVerisium(logPath, { characterName: 'HeroOne', onlyMatchingCharacter: true });
    assert.equal(sameSession.detected.v_a1_grim_tangle?.character, 'HeroOne', 'Without a logout the same lines credit HeroOne');
    fs.writeFileSync(logPath, lines.join('\r\n') + '\r\n', 'utf8');

    const scan = await scanClientLogForVerisium(logPath, { characterName: 'HeroOne', onlyMatchingCharacter: true });
    assert.equal(scan.ok, true);
    assert.deepEqual(scan.detected, {}, 'Post-logout Farrow line must NOT credit HeroOne');
    assert.deepEqual(scan.visitedZones, [], 'Post-logout zones must NOT credit HeroOne');

    const liveLog = path.join(tmpDir, 'LiveClient.txt');
    fs.writeFileSync(liveLog, '2026/12/22 10:00:00 100 [INFO Client 1] : HeroOne (Ranger) is now level 12\r\n2026/12/22 10:00:01 101 [INFO Client 1] : You have entered Clearfell.\r\n', 'utf8');
    const watcher = new ClientLogWatcher(liveLog);
    watcher.filePath = liveLog;
    const events = [];
    watcher.on('zone', (z) => events.push({ type: 'zone', ...z }));
    watcher.on('character', (c) => events.push({ type: 'character', ...c }));
    watcher.on('character-reset', (r) => events.push({ type: 'reset', ...r }));
    watcher._readTailAndParse(liveLog);
    assert.equal(watcher.character?.name, 'HeroOne');
    assert.equal(watcher.currentZone, 'Clearfell');

    const part1 = Buffer.from('2026/12/22 10:00:02 102 [INFO Client 1] Connecting to login', 'utf8');
    const part2 = Buffer.from(' server\r\n2026/12/22 10:00:03 103 [INFO Client 1] : You have entered Ogham Manor.\r\n', 'utf8');
    watcher._feedBuffer(part1, false);
    watcher._feedBuffer(part2, false);

    assert.equal(watcher.character, null);
    assert.equal(watcher.currentZone, 'Ogham Manor');
    assert.ok(events.some((e) => e.type === 'reset' && e.reason === 'character-select'));
    assert.ok(events.some((e) => e.type === 'zone' && e.zone === 'Ogham Manor'), 'Post-boundary zone event must still be emitted');
    watcher.stop();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('RC13 Sol P1-9, P2 market/shopping/currency/XML/AI/KB/inbox/export/diag fixes', async () => {
  // 1. XML CDATA/Notes must NOT overwrite real stats
  const xmlWithCdata = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="72" className="Witch" characterName="RealHero">
    <PlayerStat stat="Life" value="800"/>
  </Build>
  <Notes><![CDATA[Example build note: <PlayerStat stat="Life" value="100"/>]]></Notes>
  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>
  <Items activeItemSet="1"><ItemSet id="1"/></Items>
</PathOfBuilding2>`;
  const parsed = parsePobXml(xmlWithCdata);
  assert.equal(parsed.stats.life, 800);

  // 2. Trade stat resolution rejects malformed & unknown explicit IDs and preserves negative textual bounds
  const statsIdx = {
    exact: new Map([['# to maximum life', [{ id: 'explicit.stat_3299347043', text: '# to maximum Life', type: 'explicit' }]]]),
    norm: new Map([['to maximum life', [{ id: 'explicit.stat_3299347043', text: '# to maximum Life', type: 'explicit' }]]]),
    all: [{ id: 'explicit.stat_3299347043', text: '# to maximum Life', type: 'explicit' }],
  };
  assert.equal(resolveTradeStatFilter({ id: 'not-a-valid-stat-id', text: '+50 to maximum Life' }, statsIdx), null);
  assert.equal(resolveTradeStatFilter({ id: 'explicit.stat_9999999999', text: '+50 to maximum Life' }, statsIdx), null);
  const negFilter = resolveTradeStatFilter('-15 to maximum Life', statsIdx);
  assert.equal(negFilter?.value?.min, -15);

  // 3. Non-unique upgrade trade query adds rarity: nonunique
  const q = buildUpgradeTradeQuery({
    slot: 'Ring 1',
    itemType: 'rare',
    targetMods: [{ id: 'explicit.stat_3299347043', min: 50 }],
    maxPriceExalted: 50,
  }, { statsIndex: statsIdx });
  assert.equal(q.query.filters.type_filters.filters.rarity.option, 'nonunique');

  // 4. Multi-item budget clamping & verifiedRates on parseBudgetToTradeCap
  const unverifiedMirror = parseBudgetToTradeCap('1 mirror', 100, null, { verifiedRates: false });
  assert.equal(unverifiedMirror.currency, 'mirror');
  assert.equal(unverifiedMirror.unverifiedRate, true);

  const budgetCap100 = parseBudgetToTradeCap('100 ex', 100);
  const firstItemPrice = normalizeShoppingItemPrice({
    item: {},
    key: 'A',
    itemCount: 2,
    remainingBudgetEx: 100,
    remainingItems: 2,
    budgetCap: budgetCap100,
    divineExaltedRate: 100,
  });
  const secondItemPrice = normalizeShoppingItemPrice({
    item: {},
    key: 'A',
    itemCount: 2,
    remainingBudgetEx: 100 - firstItemPrice.maxPrice,
    remainingItems: 1,
    budgetCap: budgetCap100,
    divineExaltedRate: 100,
  });
  assert.ok(firstItemPrice.maxPrice + secondItemPrice.maxPrice <= 100);
  const zeroRem = normalizeShoppingItemPrice({
    item: { maxPrice: 10, priceCurrency: 'exalted' },
    key: 'B',
    itemCount: 2,
    remainingBudgetEx: 0,
    remainingItems: 1,
    budgetCap: budgetCap100,
    divineExaltedRate: 100,
  });
  assert.equal(zeroRem.insufficientBudget, true);

  // 5. Small currency precision preserved (0.004 div != 0) & offline fallback explicitly unverified
  assert.equal(roundPrice(0.004), 0.004);
  const tmpCurDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-rc13-cur-'));
  try {
    const curSvc = new CurrencyRatesClient(tmpCurDir, { fetchImpl: async (url, options) => {
    assert.equal(require('./helpers/fake-internet').isOfficialExchangeRequest(url, options),true);
    throw new Error('offline');
  } });
    const offlineCat = await curSvc.getCategory('Conquerors of Wraeclast', 'Currency', { forceRefresh: true });
    assert.equal(offlineCat.exaltedConversionVerified, false);
    assert.equal(offlineCat.verified, false);
  } finally {
    fs.rmSync(tmpCurDir, { recursive: true, force: true });
  }

  // 6. Offline memory rejects questions/hypotheticals; CI filter blocks passive life & spares Focus verb; JSON envelope fails closed
  assert.equal(offlineMemoryOps({ decisions: [] }, [{ role: 'user', text: 'Should I switch to Lightning Spear?' }]).length, 0);
  assert.equal(offlineMemoryOps({ decisions: [] }, [{ role: 'user', text: 'Maybe I might try Spark later' }]).length, 0);
  assert.equal(offlineMemoryOps({ decisions: [] }, [{ role: 'user', text: 'I want to keep using Lightning Spear' }]).length, 1);

  assert.equal(isForbiddenCiLifeProse('Allocate maximum life nodes on the passive tree'), true);
  assert.equal(isForbiddenCiLifeProse('Focus on socketing a Body Rune into your Wand'), false);

  assert.equal(isValidCoachSimRequest({ kind: 'query', queryType: 'unsupported_bogus_type' }), false);
  assert.equal(isValidCoachSimRequest({ kind: 'whatif', gemChanges: [{ bogus: 'x' }] }), false);
  const truncScan = scanOuterJsonEnvelope('{"outer": [1, 2, {"inner": 3}');
  assert.equal(truncScan.malformed, true);
  assert.equal(truncScan.parsed, null);

  // 7. KB Roman numerals & personal readiness check
  const kb = new KnowledgeBase(path.join(ROOT, 'kb'));
  const personalHits = kb.selectAutoAnswerHits('Am I ready for Act IV boss with my current resists?');
  assert.equal(personalHits.length, 0, 'KB must not intercept personalized readiness questions');
  const romanHits = kb.selectAutoAnswerHits('What are the permanent buffs in Act IV?');
  assert.ok(Array.isArray(romanHits), 'KB Roman numeral query executes cleanly');

  // 8. AgentInboxManager validates constructor paths & rejects >5MiB screenshots
  const tmpInboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-rc13-inbox-'));
  try {
    assert.throws(() => new AgentInboxManager({ inboxDir: '\\\\evil-host\\share\\inbox' }), /UNC/i);
    const inbox = new AgentInboxManager({
      inboxDir: path.join(tmpInboxDir, 'inbox'),
      answersDir: path.join(tmpInboxDir, 'answers'),
    });
    const bigPng = 'data:image/png;base64,' + Buffer.alloc(6 * 1024 * 1024, 0x41).toString('base64');
    assert.throws(
      () => inbox.createQuestion({ question: 'test', screenshots: [bigPng] }),
      (err) => err && err.statusCode === 400
    );
    inbox.stopWatching();
  } finally {
    fs.rmSync(tmpInboxDir, { recursive: true, force: true });
  }

  // 9. Build Planner export skips unresolved occurrence index instead of silently falling back
  const expDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-rc13-exp-'));
  try {
    const res = writeOrMergeBuildFile({
      mode: 'new',
      customDir: expDir,
      buildName: 'TestOcc',
      fullBuildObj: {
        name: 'TestOcc',
        skills: [{ id: 'Spark', support_skills: [] }],
      },
      addedEntries: {
        supports: [{ id: 'ArcaneTempo', target_skill_id: 'Spark', target_skill_occurrence: 2 }],
      },
    });
    assert.equal(res.ok, true);
    assert.equal(res.counts.addedSupports, 0);
    assert.equal(res.counts.skippedSupports, 1);
  } finally {
    fs.rmSync(expDir, { recursive: true, force: true });
  }

  // 10. Diagnostic log redacts spaced Windows usernames and build filenames
  const spaced = redactSecretStrings('C:\\Users\\Jane Doe\\AppData\\Roaming\\poe2\\builds\\SecretHero.json');
  assert.ok(!spaced.includes('Jane Doe'), `Expected spaced username redacted, got: ${spaced}`);
  assert.ok(!spaced.includes('SecretHero'), `Expected build filename redacted, got: ${spaced}`);
  const recorder = new DiagnosticLogRecorder();
  const { bundle } = recorder.buildBundle({
    runtime: { currentZone: 'Clearfell', clientLogPath: 'C:\\Users\\Jane Doe\\Client.txt', secretField: 'leak' },
  });
  assert.equal(bundle.runtime.clientLogPath, undefined);
  assert.equal(bundle.runtime.secretField, undefined);
  assert.equal(bundle.runtime.currentZone, 'Clearfell');

  // 11. Poe2TradeClient aborts on insufficientBudget without hitting live Trade API
  const tmpTradeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-rc13-trade-'));
  try {
    const tc = new Poe2TradeClient(tmpTradeDir);
    tc._ensureStatsIndex = async () => statsIdx;
    tc._fetchJson = async () => { throw new Error('Must not call network on insufficientBudget'); };
    const abortRes = await tc.searchUpgradeListing({
      league: 'Conquerors of Wraeclast',
      category: 'armour.boots',
      maxPrice: 0,
      priceCurrency: 'exalted',
    });
    assert.equal(abortRes.insufficientBudget, true);
    assert.equal(abortRes.listings.length, 0);
  } finally {
    fs.rmSync(tmpTradeDir, { recursive: true, force: true });
  }
});

test('RC13 Sol P1-18 & P2 local API token auth + standalone crypto import + oversized screenshot rejection', async () => {
  const serverSrc = fs.readFileSync(path.join(ROOT, 'hub', 'server.js'), 'utf8');
  assert.match(serverSrc, /const crypto = require\('crypto'\);/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-rc13-srv-'));
  const token = 'test-local-token-rc13';
  const { server, agentInbox } = createLocalHubServer({ dataDir: tmpDir, localAuthToken: token, watchAnswers: false });
  assert.equal(agentInbox.inboxDir, process.env.POE2_AGENT_INBOX_DIR);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const unauthAsk = await fetch(`${baseUrl}/api/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'test' }),
    });
    assert.equal(unauthAsk.status, 403);

    const unauthModels = await fetch(`${baseUrl}/api/providers/models`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'gemini' }),
    });
    assert.equal(unauthModels.status, 403);

    const bigPng = 'data:image/png;base64,' + Buffer.alloc(6 * 1024 * 1024, 0x42).toString('base64');
    const bigShotRes = await fetch(`${baseUrl}/api/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-poe2-local-token': token },
      body: JSON.stringify({ question: 'Check this', screenshots: [bigPng] }),
    });
    assert.equal(bigShotRes.status, 400);
  } finally {
    agentInbox.stopWatching();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('RC13 P2-1, P2-2, Sol P1-13, P1-14, P2 detailed browser windows & native helper contracts', async () => {
  const cs = fs.readFileSync(path.join(ROOT, 'overlay', 'win-helper', 'Poe2WinHelper.cs'), 'utf8');
  assert.ok(cs.includes('CapturePostCloseClipboardSequence'), 'Must capture post-close clipboard sequence number');
  assert.ok(cs.includes('ListBrowserWindowsDetailed') && cs.includes('LIST_BROWSER_WINDOWS_DETAILED'), 'Must expose detailed browser window enumeration');
  assert.ok(cs.includes('isStagedClipboardIntact'), 'SendInstantChatCommand must verify staged clipboard sequence and owner before paste');
  assert.ok(cs.includes('sent-clipboard-restore-failed'), 'Must report clipboard restore failures honestly');
  assert.ok(cs.includes('QueuedCommand') && cs.includes('ElapsedMsSince'), 'Must enforce monotonic queue-inclusive expiry');
  assert.ok(!cs.includes('fmt == Native.CF_DIB && hasDibV5'), 'Must not silently skip CF_DIB when CF_DIBV5 exists');

  const fakeProc = new EventEmitter();
  fakeProc.stdout = new EventEmitter();
  const sampleTitle = 'Trade - Path of Exile 2 | Ring, Amulet; Search';
  const sampleB64 = Buffer.from(sampleTitle, 'utf8').toString('base64');
  fakeProc.stdin = {
    on() {},
    end() { setImmediate(() => fakeProc.emit('exit', 0)); },
    write(line) {
      const [id, cmd] = String(line).trim().split('|');
      if (cmd === 'LIST_BROWSER_WINDOWS_DETAILED') {
        setImmediate(() => fakeProc.stdout.emit('data', Buffer.from(`OK|${id}|123456:7890:${sampleB64}\n`, 'utf8')));
      } else if (cmd === 'POE_FOREGROUND_ID') {
        setImmediate(() => fakeProc.stdout.emit('data', Buffer.from(`OK|${id}|100:200\n`, 'utf8')));
      } else if (cmd === 'CHAT') {
        setImmediate(() => fakeProc.stdout.emit('data', Buffer.from(`OK|${id}|sent-clipboard-restore-failed\n`, 'utf8')));
      }
    },
  };
  fakeProc.kill = () => {};

  const bridge = new WindowsInputBridge({
    spawnImpl: () => fakeProc,
    resolveNativeHelperPathImpl: () => 'C:\\fake\\poe2-win-helper.exe',
  });
  bridge.start();
  const detailed = await bridge.listBrowserWindowsDetailed();
  assert.deepEqual(detailed, [{ hwnd: '123456', pid: 7890, title: sampleTitle }]);

  const chatRes = await bridge.sendChatCommand('/hideout');
  assert.equal(chatRes.ok, true);
  assert.equal(chatRes.clipboardRestoreFailed, true);

  const stopRes = await bridge.stopGracefully(500);
  assert.equal(stopRes.ok, true);

  const tbm = new TradeBrowserManager({ winInput: bridge });
  assert.equal(typeof tbm.winInput.listBrowserWindowsDetailed, 'function');

  const mainSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'main.js'), 'utf8');
  const chatHandler = mainSrc.match(/ipcMain\.handle\('overlay:chat-command'[\s\S]*?\n\s*\}\);/);
  assert.ok(chatHandler, 'Expected overlay:chat-command handler');
  assert.ok(!chatHandler[0].includes('clipboard.writeText'), 'overlay:chat-command must NEVER auto-overwrite user clipboard on refusal');
});

test('RC13 P2-4 / Sol P1-11, P1-12, P2/P3 renderer & Electron 45 verification', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const electronMajor = parseInt(String(pkg.devDependencies.electron || '').replace(/^[^\d]*/, ''), 10);
  assert.ok(electronMajor >= 43, `Expected supported Electron runtime (>=43), got ${pkg.devDependencies.electron}`);

  const appSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'app.js'), 'utf8');
  assert.ok(appSrc.includes('ASK_DELIVERED_VERSIONS_KEY'), 'Ask Inbox replay must track delivered versions durably outside bounded chat history');
  assert.ok(appSrc.includes('closeFeedbackReviewModal'), 'Feedback review modal must integrate into Escape/closeModal/force-close lifecycle');
  assert.ok(appSrc.includes("apiKeys: { [provider]: '' }"), 'Clearing inactive provider key must not switch aiProvider');
  assert.ok(appSrc.includes('sameLeagueNinjaRate'), 'Economy search must not borrow divine rate from another league');
  assert.ok(appSrc.includes("const reqZone = state.currentZone || '';"), 'Ask AI must preserve request-time zone');

  const ciYml = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.ok(ciYml.includes("ALLOW_UNSIGNED_DEV: '1'"), 'CI must set ALLOW_UNSIGNED_DEV=1 for unsigned helper test builds');
});

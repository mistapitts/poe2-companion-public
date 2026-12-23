'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
require('./helpers/isolated-env');

const tracker = require('../overlay/verisium-tracker');
const {
  findPoe2ConfigIniPath,
  hasUnsupportedIniEncoding,
  readPoe2DialogueLogStatus,
} = tracker;

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function makeTempConfig(iniBody, { withBom = false, rawBuf = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-ini-ro-test-'));
  const cfgDir = path.join(dir, 'My Games', 'Path of Exile 2');
  fs.mkdirSync(cfgDir, { recursive: true });
  const cfgPath = path.join(cfgDir, 'poe2_production_Config.ini');
  if (rawBuf) {
    fs.writeFileSync(cfgPath, rawBuf);
  } else {
    fs.writeFileSync(cfgPath, (withBom ? '\uFEFF' : '') + iniBody, 'utf8');
  }
  return { dir, cfgPath };
}

test('Strictly read-only Verisium dialogue config: detects OFF/ON/missing/UTF-16 and leaves fake config byte-for-byte unchanged', () => {
  assert.equal(tracker.enablePoe2DialogueLogging, undefined, 'must not export any PoE 2 config writer');
  assert.equal(tracker.probePoe2ProcessState, undefined);

  const sampleOff = '[DISPLAY]\r\noutput_all_dialogue_to_chat=true\r\n\r\n[UI]\r\nshow_local_chat=true\r\noutput_all_dialogue_to_chat=false\r\n';
  const { dir: d1, cfgPath: p1 } = makeTempConfig(sampleOff, { withBom: true });
  const before1 = fs.readFileSync(p1);
  try {
    assert.equal(findPoe2ConfigIniPath({ documentsDir: d1 }), p1);
    const st = readPoe2DialogueLogStatus({ documentsDir: d1 });
    assert.equal(st.found, true);
    assert.equal(st.enabled, false, '[UI] section must take precedence over other sections');
    assert.equal(st.settingFound, true);
    assert.equal(st.unsupportedEncoding, false);
    assert.ok(fs.readFileSync(p1).equals(before1), 'fake poe2_production_Config.ini must remain byte-for-byte unchanged');
  } finally {
    fs.rmSync(d1, { recursive: true, force: true });
  }

  const sampleOn = '[UI]\noutput_all_dialogue_to_chat=true\n';
  const { dir: d2, cfgPath: p2 } = makeTempConfig(sampleOn);
  const before2 = fs.readFileSync(p2);
  try {
    const st = readPoe2DialogueLogStatus({ documentsDir: d2 });
    assert.equal(st.found, true);
    assert.equal(st.enabled, true);
    assert.ok(fs.readFileSync(p2).equals(before2), 'ON config must remain byte-for-byte unchanged');
  } finally {
    fs.rmSync(d2, { recursive: true, force: true });
  }

  const sampleMissing = '[UI]\nshow_local_chat=true\n';
  const { dir: d3, cfgPath: p3 } = makeTempConfig(sampleMissing);
  const before3 = fs.readFileSync(p3);
  try {
    const st = readPoe2DialogueLogStatus({ documentsDir: d3 });
    assert.equal(st.found, true);
    assert.equal(st.enabled, false);
    assert.equal(st.settingFound, false);
    assert.ok(fs.readFileSync(p3).equals(before3), 'missing-key config must remain byte-for-byte unchanged');
  } finally {
    fs.rmSync(d3, { recursive: true, force: true });
  }

  const utf16Buf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('[UI]\r\noutput_all_dialogue_to_chat=false\r\n', 'utf16le')]);
  const { dir: d4, cfgPath: p4 } = makeTempConfig('', { rawBuf: utf16Buf });
  try {
    assert.equal(hasUnsupportedIniEncoding(utf16Buf), true);
    const st = readPoe2DialogueLogStatus({ documentsDir: d4 });
    assert.equal(st.found, true);
    assert.equal(st.enabled, null);
    assert.equal(st.unsupportedEncoding, true);
    assert.ok(fs.readFileSync(p4).equals(utf16Buf), 'UTF-16LE config must remain byte-for-byte unchanged');
  } finally {
    fs.rmSync(d4, { recursive: true, force: true });
  }
});

test('v1.3.11 Strictly Read-Only PoE 2 Config Policy: zero writes anywhere in overlay, read-only Re-check & Reset preserved', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.ok(read('overlay/renderer/index.html').includes(`PoE2 Companion v${pkg.version}`));

  const trackerSrc = read('overlay/verisium-tracker.js');
  assert.doesNotMatch(trackerSrc, /writeFileSync|renameSync|enablePoe2DialogueLogging/, 'verisium-tracker.js must be 100% read-only');

  const mainJs = read('overlay/main.js');
  assert.doesNotMatch(mainJs, /enablePoe2DialogueLogging|maybeAutoEnablePoe2DialogueLog|verisium:enable-dialogue|dialogueAutoEnableTimer/, 'main.js must never auto-enable or write poe2_production_Config.ini');
  assert.match(mainJs, /ipcMain\.handle\('verisium:dialogue-status'/);
  assert.match(mainJs, /ipcMain\.handle\('verisium:dismiss-dialogue-notice'/);
  assert.match(mainJs, /if \(reset \|\| checked === null\)/);
  assert.match(mainJs, /const cur = readVerisiumScope\(curCfg, safeKey\)/);

  const preload = read('overlay/preload.js');
  assert.doesNotMatch(preload, /enableVerisiumDialogueLogging|onVerisiumDialogueStatus/);
  assert.match(preload, /getVerisiumDialogueStatus/);
  assert.match(preload, /dismissVerisiumDialogueNotice/);

  const guideJs = read('overlay/renderer/guide.js');
  assert.doesNotMatch(guideJs, /verisium-enable-dialogue-btn|onEnableDialogueLogging/);
  assert.match(guideJs, /never modifies your PoE 2 settings file/i);
  assert.match(guideJs, /verisium-recheck-dialogue-btn/);
  assert.match(guideJs, /verisium-dialogue-alert warn/);
  assert.match(guideJs, /verisium-dialogue-alert ok/);
  assert.match(guideJs, /already found before turning this on won't populate/i);
  assert.match(guideJs, /verisium-reset-btn/);

  const appJs = read('overlay/renderer/app.js');
  assert.doesNotMatch(appJs, /onEnableDialogueLogging|enableVerisiumDialogueLogging/);
  assert.match(appJs, /onResetVerisiumEntry/);
  assert.match(appJs, /PoE 2 Dialogue Logging is OFF/);
  assert.match(appJs, /applyVerisiumDialogueStatus/);
  assert.match(appJs, /scopeKeyAtStart/);
  assert.match(appJs, /refreshVerisiumDialogueStatus/);
});

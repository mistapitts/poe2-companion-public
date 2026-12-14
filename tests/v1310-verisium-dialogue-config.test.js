'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  findPoe2ConfigIniPath,
  hasUnsupportedIniEncoding,
  readPoe2DialogueLogStatus,
  enablePoe2DialogueLogging,
} = require('../overlay/verisium-tracker');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function makeTempConfig(iniBody, { withBom = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-ini-test-'));
  const cfgDir = path.join(dir, 'My Games', 'Path of Exile 2');
  fs.mkdirSync(cfgDir, { recursive: true });
  const cfgPath = path.join(cfgDir, 'poe2_production_Config.ini');
  fs.writeFileSync(cfgPath, (withBom ? '\uFEFF' : '') + iniBody, 'utf8');
  return { dir, cfgPath };
}

test('Verisium dialogue config: reads false/true, requires confirmed stopped state & preserves BOM/CRLF', () => {
  const sampleIni = '[DISPLAY]\r\nfullscreen=false\r\n\r\n[UI]\r\nshow_local_chat=true\r\noutput_all_dialogue_to_chat=false\r\nuse_wasd_to_move=false\r\n';
  const { dir, cfgPath } = makeTempConfig(sampleIni, { withBom: true });
  try {
    assert.equal(findPoe2ConfigIniPath({ documentsDir: dir, forWrite: true }), cfgPath);

    const st0 = readPoe2DialogueLogStatus({ documentsDir: dir });
    assert.equal(st0.found, true);
    assert.equal(st0.enabled, false);
    assert.equal(st0.settingFound, true);
    assert.equal(st0.configPath, cfgPath);

    const blocked = enablePoe2DialogueLogging({ documentsDir: dir, poe2ProcessState: 'running' });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, 'poe2_running');
    assert.match(blocked.message, /Options → Interface → Chat → Output Dialogue to Chat/i);

    const unknown = enablePoe2DialogueLogging({ documentsDir: dir, poe2ProcessState: 'unknown' });
    assert.equal(unknown.ok, false);
    assert.equal(unknown.reason, 'poe2_state_unknown');
    assert.equal(readPoe2DialogueLogStatus({ documentsDir: dir }).enabled, false);

    const enabled = enablePoe2DialogueLogging({ documentsDir: dir, poe2ProcessState: 'stopped' });
    assert.equal(enabled.ok, true);
    assert.equal(enabled.changed, true);
    assert.match(enabled.message, /already found before now won't populate/i);

    const rawAfter = fs.readFileSync(cfgPath, 'utf8');
    assert.ok(rawAfter.startsWith('\uFEFF'), 'must preserve UTF-8 BOM');
    assert.ok(rawAfter.includes('show_local_chat=true\r\noutput_all_dialogue_to_chat=true\r\nuse_wasd_to_move=false\r\n'));

    const st1 = readPoe2DialogueLogStatus({ documentsDir: dir });
    assert.equal(st1.enabled, true);

    const again = enablePoe2DialogueLogging({ documentsDir: dir, poe2ProcessState: 'stopped' });
    assert.equal(again.ok, true);
    assert.equal(again.alreadyEnabled, true);
    assert.equal(again.changed, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Verisium dialogue config: [UI]-only write handles duplicate keys & refuses UTF-16LE / missing authoritative doc path', () => {
  const dupIni = '[DISPLAY]\noutput_all_dialogue_to_chat=false\n\n[UI]\noutput_all_dialogue_to_chat=false\nshow_local_chat=true\noutput_all_dialogue_to_chat=false\n';
  const { dir, cfgPath } = makeTempConfig(dupIni);
  const emptyDocDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-empty-docs-'));
  try {
    assert.equal(findPoe2ConfigIniPath({ documentsDir: emptyDocDir, forWrite: true }), null);

    const res = enablePoe2DialogueLogging({ documentsDir: dir, poe2ProcessState: 'stopped' });
    assert.equal(res.ok, true);
    assert.equal(res.changed, true);
    const raw = fs.readFileSync(cfgPath, 'utf8');
    assert.ok(raw.includes('[DISPLAY]\noutput_all_dialogue_to_chat=false\n'));
    assert.ok(raw.includes('[UI]\noutput_all_dialogue_to_chat=true\nshow_local_chat=true\noutput_all_dialogue_to_chat=true\n'));
    assert.equal(readPoe2DialogueLogStatus({ documentsDir: dir }).enabled, true);

    const utf16Buf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('[UI]\r\noutput_all_dialogue_to_chat=false\r\n', 'utf16le')]);
    fs.writeFileSync(cfgPath, utf16Buf);
    assert.equal(hasUnsupportedIniEncoding(utf16Buf), true);
    const utf16Res = enablePoe2DialogueLogging({ documentsDir: dir, poe2ProcessState: 'stopped' });
    assert.equal(utf16Res.ok, false);
    assert.equal(utf16Res.reason, 'unsupported_encoding');
    assert.ok(fs.readFileSync(cfgPath).equals(utf16Buf));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(emptyDocDir, { recursive: true, force: true });
  }
});

test('Verisium dialogue config: inserts output_all_dialogue_to_chat=true under [UI] if key missing', () => {
  const { dir, cfgPath } = makeTempConfig('[GENERAL]\nfoo=bar\n\n[UI]\nshow_local_chat=true\n');
  try {
    const st0 = readPoe2DialogueLogStatus({ documentsDir: dir });
    assert.equal(st0.found, true);
    assert.equal(st0.enabled, false);
    assert.equal(st0.settingFound, false);

    const res = enablePoe2DialogueLogging({ documentsDir: dir, poe2ProcessState: 'stopped' });
    assert.equal(res.ok, true);
    assert.equal(res.changed, true);

    const raw = fs.readFileSync(cfgPath, 'utf8');
    assert.ok(raw.includes('[UI]\noutput_all_dialogue_to_chat=true\nshow_local_chat=true\n'));
    assert.equal(readPoe2DialogueLogStatus({ documentsDir: dir }).enabled, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v1.3.10 Verisium UI, IPC & cross-model hardening: autoHandled, legacy migration on Reset, pinned scan scope & monotonic status', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.ok(read('overlay/renderer/index.html').includes(`PoE2 Companion v${pkg.version}`));

  const mainJs = read('overlay/main.js');
  assert.match(mainJs, /ipcMain\.handle\('verisium:dialogue-status'/);
  assert.match(mainJs, /ipcMain\.handle\('verisium:enable-dialogue'/);
  assert.match(mainJs, /ipcMain\.handle\('verisium:dismiss-dialogue-notice'/);
  assert.match(mainJs, /probePoe2ProcessState/);
  assert.match(mainJs, /verisiumDialogueAutoHandled/);
  assert.match(mainJs, /maybeAutoEnablePoe2DialogueLog\(\{ trigger: 'poe2-exit', retryOnRunning: true \}\)/);
  assert.match(mainJs, /if \(reset \|\| checked === null\)/);
  assert.match(mainJs, /const hasScoped = Boolean\(byScope\[safeKey\]/);

  const preload = read('overlay/preload.js');
  assert.match(preload, /getVerisiumDialogueStatus/);
  assert.match(preload, /enableVerisiumDialogueLogging/);
  assert.match(preload, /dismissVerisiumDialogueNotice/);
  assert.match(preload, /onVerisiumDialogueStatus/);

  const guideJs = read('overlay/renderer/guide.js');
  assert.match(guideJs, /verisium-dialogue-alert warn/);
  assert.match(guideJs, /verisium-dialogue-alert ok/);
  assert.match(guideJs, /willAutoOnClose = !dialogueStatus\.autoHandled/);
  assert.match(guideJs, /already found before now won't populate/i);
  assert.match(guideJs, /verisium-reset-btn/);

  const appJs = read('overlay/renderer/app.js');
  assert.match(appJs, /onResetVerisiumEntry/);
  assert.match(appJs, /PoE 2 Dialogue Logging is OFF/);
  assert.match(appJs, /applyVerisiumDialogueStatus/);
  assert.match(appJs, /scopeKeyAtStart/);
  assert.match(appJs, /refreshVerisiumDialogueStatus/);
});

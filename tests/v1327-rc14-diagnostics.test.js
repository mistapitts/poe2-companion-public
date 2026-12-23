'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
require('./helpers/isolated-env');

const { startMainApp } = require('./helpers/main-app');
const { DiagnosticLogRecorder, sanitizeValue } = require('../overlay/diagnostic-log');
const { redactText } = require('../hub/privacy-sanitizer');

const build = (characterName) => ({
  characterName, className: 'Sorceress', ascendClassName: 'Stormweaver', level: 80, saveRev: 1, parserVersion: 2, pobQuestBuffs: [],
  importedAt: '2026-12-01T10:00:00.000Z', equipped: {}, mainSkillName: 'Spark',
  skills: [{ index: 1, displayLabel: `Spark for ${characterName}`, enabled: true, gems: [{}] }],
});

test('RC14 an exported diagnostic log holds no character name, not even one written by an older version', async (t) => {
  const app = await startMainApp(t, {
    config: {
      autoCharacter: { name: 'Zorblax', level: 80, className: 'Stormweaver' },
      characterProgress: { default: { visitedZones: [] }, zorblax_twink: { visitedZones: ['Clearfell'] } },
      verisiumProgressByScope: { 'some league|quuxina': {}, 'some league|all': {} },
    },
    files: {
      'builds/Zorblax.json': build('Zorblax'),
      'builds/Vexmoor.json': build('Vexmoor'),
      'diagnostic-events.json': {
        events: [
          { ts: '2026-11-01T10:00:00.000Z', source: 'build', action: 'shop:start', detail: { character: 'Zorblax', budget: '50 exalted' } },
          { ts: '2026-11-01T10:01:00.000Z', source: 'build', action: 'shop:start', detail: { character: { name: 'Vexmoor', level: 12 }, characters: ['Quuxina'] } },
          { ts: '2026-11-01T10:02:00.000Z', source: 'error', action: 'shop:error', detail: 'No build for zorblax_twink; asked for all of Zorblax\'s items' },
          { ts: '2026-11-01T10:03:00.000Z', source: 'error', action: 'pob:load', detail: { file: 'C:\\Users\\Jane van Dyke\\AppData\\Roaming\\x\\builds\\My Best Hero.json', Vexmoor: 'saved' } },
        ],
      },
    },
  });
  app.send('overlay:log-action', { source: 'build', action: 'shop:start', detail: { character: 'Vexmoor', note: 'Quuxina asked' } });

  const { text, bundle } = await app.invoke('overlay:get-diagnostic-log', { characterName: 'Zorblax', activeTab: 'build' });
  assert.doesNotMatch(text, /zorblax|vexmoor|quuxina|jane|dyke|best hero/i);
  assert.equal(bundle.recentActions.filter((e) => e.action === 'shop:start').length, 3, 'The actions themselves stay in the log');
  assert.equal(bundle.recentActions.find((e) => e.action === 'shop:start').detail.budget, '50 exalted');
  assert.equal(bundle.recentActions[1].detail.character.level, 12, 'Only the identity is removed from a character object');
  assert.match(bundle.recentActions.find((e) => e.action === 'shop:error').detail, /asked for all of/, 'The word "all" is no character name');
  assert.equal(bundle.savedBuild.mainSkill, 'Spark');
  assert.equal(bundle.savedBuild.hasCharacterName, true);

  app.electronApp.emit('will-quit');
  const onDisk = fs.readFileSync(path.join(app.userData, 'diagnostic-events.json'), 'utf8');
  assert.doesNotMatch(onDisk, /"character": ?"Zorblax"|"name": ?"Vexmoor"|My Best Hero|Jane/, 'The old file itself is cleaned as well');
});

test('RC14 the diagnostic log says whether a build is saved, from the status the app really reports', async (t) => {
  const withBuild = await startMainApp(t, { config: { autoCharacter: { name: 'Zorblax' } }, files: { 'builds/Zorblax.json': build('Zorblax') } });
  const status = (await withBuild.invoke('overlay:get-diagnostic-log', {})).bundle.runtime.pobStatus;
  assert.deepEqual([status.hasSavedBuild, status.savedBuildCount, status.hasBuildForCurrentCharacter], [true, 1, true], 'RC13 always said false');
});

test('RC14 without a saved build the diagnostic log says so', async (t) => {
  const app = await startMainApp(t);
  const status = (await app.invoke('overlay:get-diagnostic-log', {})).bundle.runtime.pobStatus;
  assert.deepEqual([status.hasSavedBuild, status.savedBuildCount, status.hasBuildForCurrentCharacter], [false, 0, false]);
});

test('RC14 the name of the Windows user never appears in the diagnostic log, inside or outside a path', () => {
  const user = os.userInfo().username;
  const recorder = new DiagnosticLogRecorder();
  recorder.record('error', 'window:error', `ENOENT: D:\\games\\${user}\\x.txt for ${user}`);
  const { text } = recorder.buildBundle({});
  if (user.length >= 3 && !/^(?:user|admin|administrator|runner|runneradmin|root|public|guest|owner|home|system|default)$/i.test(user)) {
    assert.ok(!text.toLowerCase().includes(user.toLowerCase()));
  }
  assert.match(text, /ENOENT/);
});

test('RC14 a user folder is removed whole, whatever the name contains and however the path is written', () => {
  const clean = (text) => redactText(text, { style: 'log' });
  for (const [path, expected] of [
    ["C:\\Users\\Mary O'Brien\\Documents\\a.txt", 'C:\\Users\\<USER>\\Documents\\a.txt'],
    ["C:\\\\Users\\\\Mary O'Brien\\\\Documents", 'C:\\\\Users\\\\<USER>\\\\Documents'],
    ["/home/mary o'brien/a.txt", '/home/<USER>/a.txt'],
    ["cannot open 'C:\\Users\\Mary van Dyke' (locked)", "cannot open 'C:\\Users\\<USER>' (locked)"],
    ["'C:\\Users\\Mary' and 'D:\\games'", "'C:\\Users\\<USER>' and 'D:\\games'"],
  ]) assert.equal(clean(path), expected);
});

test('RC14 P2 folders on a server, session cookies and profile links are removed in every spelling', () => {
  for (const [text, expected] of [
    ["\\\\server\\Users\\Mary O'Brien\\a.txt", '<NETWORK_PATH>'],
    ['Your agent inbox "\\\\nas\\homes\\Mary Ann" cannot be used', 'Your agent inbox "<NETWORK_PATH>" cannot be used'],
    ['{"dir":"\\\\\\\\nas\\\\homes\\\\Mary Ann","ok":true}', '{"dir":"<NETWORK_PATH>","ok":true}'],
    ['//nas/homes/mary/inbox, file://nas/homes/mary', '<NETWORK_PATH>, <NETWORK_PATH>'],
    ['read https://example.com/homes/list // then this/that', 'read https://example.com/homes/list // then this/that'],
    ['POESESSID: 0123abcd; "POESESSID":"0123abcd", POESESSID=0123abcd', 'POESESSID: [redacted]; "POESESSID":"[redacted]", POESESSID=[redacted]'],
    ['poe.ninja/poe2/profile/Mary-1234/character/Zorblax is me', 'poe.ninja/poe2/profile/[redacted] is me'],
    ['(www.pathofexile.com/account/view-profile/Mary-1234)', '(www.pathofexile.com/account/[redacted])'],
    ['https://poe.ninja/poe2/profile/Mary-1234', 'https://poe.ninja/poe2/profile/[redacted]'],
    ['poe.ninja/poe2/builds/dawn', 'poe.ninja/poe2/builds/dawn'],
  ]) assert.equal(redactText(text), expected);
});

test('RC14 a build file is not named, wherever it is saved and however it is written', () => {
  for (const [text, expected] of [
    ['C:\\Users\\Mary Ann Smith\\Documents\\Path of Building (PoE2)\\Builds\\Act 3\\Mary Ann.xml', 'C:\\Users\\<USER>\\Documents\\Path of Building (PoE2)\\Builds\\<BUILD_FILE>'],
    ['opened D:\\PoB\\Mary Ann.xml and E:/my builds/Second One.build, then stopped', 'opened D:\\PoB\\<BUILD_FILE> and E:/my builds/<BUILD_FILE>, then stopped'],
    ['PoE2 Companion Exports\\Mary Ann.build is empty', 'PoE2 Companion Exports\\<BUILD_FILE> is empty'],
    ['{"file":"Mary Ann.build","ok":true}', '{"file":"<BUILD_FILE>","ok":true}'],
    ['and/or I exported MaryAnn.build', 'and/or I exported <BUILD_FILE>'],
    ['Save .build File failed: could not read Settings.xml', 'Save .build File failed: could not read Settings.xml'],
  ]) assert.equal(redactText(text), expected);
});

test('RC14 a text that is cleaned a second time stays as it is', () => {
  const text = [
    'api_key=sk-abcdefghijklmnop, password: "hunter 22"; token=abcdef username=mary@example.com',
    'POESESSID=0123abcd Authorization: Bearer abcdefgh12345678 player_name: Zorblax',
    'https://mary:abcdef@example.com/a?code=1&b=2 poe.ninja/poe2/profile/Mary-1234/character/Zorblax (https://poe.ninja/x?y=1)',
    'mary@example.com Mary#1234 "character":"Zorblax" @From <AB> Zorblax: hi @Zorblax Hi, I would like to buy your ring',
    "C:\\Users\\Mary O'Brien\\builds\\Zorblax.json was read before config.json",
    '\\\\nas\\homes\\Mary, Builds\\Mary Ann.xml, /home/mary/a.txt',
  ].join('\n');
  for (const style of ['feedback', 'log']) {
    const options = { style, names: ['Zorblax'], usernames: ['mary'] };
    const once = redactText(text, options);
    assert.doesNotMatch(once, /mary|zorblax|hunter|abcdef|0123|\]\]/i);
    assert.match(once, /was read before config\.json/);
    assert.equal(redactText(once, options), once);
  }
});

test('RC14 long and odd texts are redacted without a noticeable wait', () => {
  const started = performance.now();
  for (const part of ['/', 'https://a.b/', '/builds/a ', 'a.xml ', '"a ', '//a/b ', '//a ', 'poe.ninja/']) redactText(part.repeat(100_000 / part.length));
  assert.ok(performance.now() - started < 5000);
});

test('RC14 yes/no facts and numbers under identity fields stay readable', () => {
  assert.deepEqual(sanitizeValue({ hasCharacterName: true, character: null, characters: 3, sender: '', user: 'x' }), {
    hasCharacterName: true, character: null, characters: 3, sender: '[REDACTED:EMPTY]', user: '[REDACTED:SET]',
  });
});

'use strict';

// The findings of the ten RC15 audits about what the app keeps: settings, campaign progress, saved builds, the data of
// earlier source runs, the diagnostic log and the address of the local API. Everything runs against the real main
// process with an isolated data folder; see helpers/main-app.js for what is replaced.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const isolated = require('./helpers/isolated-env');

const { noteCharacterLevel } = require('../overlay/character-restart');
const { DiagnosticLogRecorder } = require('../overlay/diagnostic-log');
const { makeLegalAcceptance } = require('../overlay/legal-consent');
const { adoptOldSourceData } = require('../overlay/old-source-data');
const { isSafeTownOrHideout } = require('../overlay/pause-guard');
const { redactText } = require('../hub/privacy-sanitizer');
const { createSettingsFile } = require('../overlay/settings-file');
const { readVerisiumScope } = require('../overlay/verisium-tracker');
const { startMainApp } = require('./helpers/main-app');
const { enter, levelUp, logLine, logText, login, pobXml, savedBuild } = require('./helpers/renderer-page');

const PROGRESS = { hero: { visitedZones: ['Clearfell'], checkedRewards: ['hooded-one'], uncheckedRewards: [], rewardSources: {}, questProgressOrder: 9 } };
const windowsError = (code) => Object.assign(new Error(`${code}: operation not permitted`), { code });
const isConfig = (target) => path.basename(String(target)) === 'overlay-config.json';
const toasts = (app) => app.sentTo('overlay:toast').map(({ title }) => title);

/** Makes one function of node:fs fail for the settings file while isHeld() is true. */
function holdConfig(t, name, code, isHeld, position = 0) {
  const real = fs[name];
  t.mock.method(fs, name, (...args) => { if (isHeld() && isConfig(args[position])) throw windowsError(code); return real(...args); });
}

function makeDir(t, name) {
  const dir = fs.mkdtempSync(path.join(isolated.root, `${name}-`));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// ------------------------------------------------------------------------------------------------------------
// The settings file
// ------------------------------------------------------------------------------------------------------------
test('RC16 settings that cannot be read for a moment are never replaced by default ones', async (t) => {
  const app = await startMainApp(t, { config: { characterProgress: PROGRESS, buildCard: 'Lightning Sorceress' } });
  let isHeld = true;
  holdConfig(t, 'readFileSync', 'EBUSY', () => isHeld);
  const shown = await app.invoke('overlay:save-client-config', { voiceTldrEnabled: true });
  isHeld = false;
  const saved = app.readConfig();
  for (const config of [shown, saved]) {
    assert.deepEqual([config.characterProgress, config.buildCard, config.voiceTldrEnabled, config.legalAcceptance.accepted], [PROGRESS, 'Lightning Sorceress', true, true], 'RC15 wrote its defaults over everything');
  }
});

test('RC16 settings that nobody could read yet are not replaced by a player who accepts the terms again', async (t) => {
  let isHeld = true;
  holdConfig(t, 'readFileSync', 'EBUSY', () => isHeld);
  const app = await startMainApp(t, { config: { characterProgress: PROGRESS, buildCard: 'Lightning Sorceress' }, clientLog: logText(login(), enter('The Riverbank'), levelUp('Hero', 51)), untilTerms: true });
  const accept = async () => { await app.invoke('overlay:show-legal-welcome'); return app.invoke('overlay:accept-legal-terms', true); };
  const refused = await accept();
  assert.deepEqual([refused.ok, app.logWatcher], [false, undefined], 'Nothing may start and save progress of its own');
  assert.match(refused.error, /cannot read its settings right now.*overlay-config\.json/);

  isHeld = false;
  const read = () => { const { buildCard, characterProgress } = app.readConfig(); return [buildCard, characterProgress.hero.checkedRewards]; };
  assert.deepEqual(read(), ['Lightning Sorceress', ['hooded-one']]);
  assert.equal((await accept()).ok, true);
  assert.deepEqual(read(), ['Lightning Sorceress', ['hooded-one']], 'RC15 wrote its defaults over everything');
});

test('RC16 what cannot be written is kept, tried again, and the player hears of it when it goes on', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const app = await startMainApp(t, { config: { characterProgress: PROGRESS } });
  let isHeld = true;
  holdConfig(t, 'renameSync', 'EPERM', () => isHeld, 1);
  await assert.rejects(async () => app.invoke('overlay:save-client-config', { buildCard: 'New goal' }), /blocking the settings file/);
  assert.equal((await app.invoke('overlay:get-client-config')).buildCard, 'New goal', 'It counts in this session all the same');
  await app.pollFocus();
  assert.deepEqual(toasts(app), []);
  t.mock.timers.tick(11_000);
  await app.pollFocus();
  assert.deepEqual(toasts(app), ['Settings Not Saved']);
  assert.notEqual(app.readConfig().buildCard, 'New goal');

  isHeld = false;
  app.electronApp.emit('will-quit');
  assert.deepEqual([app.readConfig().buildCard, app.readConfig().characterProgress], ['New goal', PROGRESS], 'The last try is made when the app closes');
  assert.deepEqual(fs.readdirSync(app.userData).filter((name) => /\.tmp$/.test(name)), []);
});

test('RC16 a settings file that was damaged while the app ran is written again from memory', async (t) => {
  const app = await startMainApp(t, { config: { characterProgress: PROGRESS } });
  await app.invoke('overlay:get-client-config');
  fs.writeFileSync(path.join(app.userData, 'overlay-config.json'), '{"characterProgress": {"hero": {"vis');
  await app.invoke('overlay:save-client-config', { buildCard: 'New goal' });
  assert.deepEqual([app.readConfig().characterProgress, app.readConfig().buildCard], [PROGRESS, 'New goal']);
});

test('RC16 a settings file that is damaged at the start is kept for a rescue by hand', (t) => {
  const file = path.join(makeDir(t, 'settings'), 'overlay-config.json');
  const half = '{"buildCard": "Lightning Sorceress", "characterProg';
  fs.writeFileSync(file, half);
  const settings = createSettingsFile(() => file);
  assert.deepEqual(settings.read(), { status: 'damaged', data: null });
  settings.write({ buildCard: '' });
  assert.deepEqual([fs.readFileSync(file.replace('.json', '.damaged.json'), 'utf8'), settings.read().data], [half, { buildCard: '' }]);
});

test('RC16 a settings file that is damaged a second time is kept as well', (t) => {
  const file = path.join(makeDir(t, 'settings'), 'overlay-config.json');
  const damaged = ['{"buildCard": "Lightning Sorc', '{"buildCard": "Ice Monk", "characterProg'];
  for (const [i, half] of damaged.entries()) {
    fs.writeFileSync(file, half);
    fs.utimesSync(file, 1000 + i, 1000 + i);
    const settings = createSettingsFile(() => file);
    settings.read();
    settings.read();
    settings.write({ buildCard: '' });
  }
  const copies = fs.readdirSync(path.dirname(file)).filter((name) => name.includes('damaged'));
  assert.deepEqual(copies.map((name) => fs.readFileSync(path.join(path.dirname(file), name), 'utf8')).sort(), damaged.toSorted());
  assert.equal(fs.readFileSync(file.replace('.json', '.damaged.json'), 'utf8'), damaged[1], 'The app names this file to the player');
});

test('RC16 the settings of an older version are taken over in one step', async (t) => {
  const app = await startMainApp(t, { config: { characterProgress: PROGRESS, tradeBrowser: 'auto-popup' } });
  const before = fs.readFileSync(path.join(app.userData, 'overlay-config.json'), 'utf8');
  assert.equal(JSON.parse(before).tradeBrowser, 'system');
  fs.writeFileSync(path.join(app.userData, 'overlay-config.json'), before.replace('"tradeBrowserDefaultMigrated": true', '"tradeBrowserDefaultMigrated": false'));

  // The power fails while the converted settings are written.
  const realWrite = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (target, content, ...rest) => {
    if (!/overlay-config\.json/.test(String(target))) return realWrite(target, content, ...rest);
    realWrite(target, String(content).slice(0, 40));
    throw windowsError('ENOSPC');
  });
  await app.invoke('overlay:get-client-config');
  t.mock.restoreAll();
  assert.deepEqual(app.readConfig().characterProgress, PROGRESS, 'RC15 wrote into the only file there was');
});

test('RC16 the danger filter that comes with the app also finds "Ignited Ground", for players who have it saved as well', async (t) => {
  const own = { id: 'mine', name: 'Mine', rules: ['burning g'] };
  const app = await startMainApp(t, { config: { dangerFilters: [{ id: 'default-safe', name: 'Default Safe Waystones', rules: ['penetr', 'burning g'] }, own] } });
  const [standard, mine] = (await app.invoke('overlay:get-client-config')).dangerFilters;
  assert.deepEqual(standard.rules, ['penetr', '(ignited|burning) g']);
  assert.deepEqual(mine, own, 'The player\'s own filter stays as it is');
  const fresh = await startMainApp(t);
  assert.ok((await fresh.invoke('overlay:get-client-config')).dangerFilters[0].rules.includes('(ignited|burning) g'));
});

// ------------------------------------------------------------------------------------------------------------
// Data of earlier source runs
// ------------------------------------------------------------------------------------------------------------
test('RC16 what the player made after an interrupted take-over of old data is not replaced by the old data', (t) => {
  const dir = makeDir(t, 'source');
  const old = path.join(dir, 'Electron');
  const current = path.join(dir, 'poe2-companion-public');
  const write = (folder, files) => {
    for (const [name, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
      fs.writeFileSync(path.join(folder, name), JSON.stringify(content));
    }
  };
  const config = (more = {}) => ({ legalAcceptance: makeLegalAcceptance(true, '1.3.26'), ...more });
  write(old, { 'builds/Hero.json': { characterName: 'Hero', level: 60 }, 'builds/Mage.json': { characterName: 'Mage' }, 'overlay-config.json': config({ buildCard: 'old' }) });
  const paths = { appData: dir, userData: current };
  const app = { isPackaged: false, getPath: (name) => paths[name], setPath: (name, to) => { paths[name] = to; } };
  t.mock.method(console, 'warn', () => {});

  // 1. The copy is complete, then the computer is switched off.
  fs.mkdirSync(current);
  const real = { renameSync: fs.renameSync, rmSync: fs.rmSync };
  let isOff = false;
  const whileOn = (name) => (...args) => {
    if (isOff) throw new Error('switched off');
    const result = real[name](...args);
    if (name === 'renameSync') isOff = true;
    return result;
  };
  for (const name of Object.keys(real)) t.mock.method(fs, name, whileOn(name));
  adoptOldSourceData(app);
  for (const name of Object.keys(real)) fs[name].mock.restore();

  // 2. The next start runs with a data folder of its own, and the player goes on there.
  paths.userData = current;
  write(current, { 'builds/Hero.json': { characterName: 'Hero', level: 92 }, 'overlay-config.json': config({ buildCard: 'new' }) });

  // 3. Every later start leaves that alone.
  for (let start = 0; start < 2; start += 1) {
    adoptOldSourceData(app);
    const read = (name) => JSON.parse(fs.readFileSync(path.join(paths.userData, name), 'utf8'));
    assert.equal(paths.userData, current);
    assert.deepEqual([read('builds/Hero.json').level, read('overlay-config.json').buildCard], [92, 'new'], 'RC15 deleted both and put the old ones back');
  }
});

// ------------------------------------------------------------------------------------------------------------
// Campaign progress
// ------------------------------------------------------------------------------------------------------------
test('RC16 a new character with the name of an earlier one starts from the beginning', async (t) => {
  const config = {
    autoCharacter: { name: 'Hero', level: 90, className: 'Sorceress' },
    characterProgress: { ...PROGRESS, mage: { visitedZones: ['Clearfell'], checkedRewards: [] } },
    verisiumProgressByScope: { 'standard|hero': { rune1: { status: 'verified' } }, 'standard|mage': { rune2: { status: 'verified' } } },
  };
  const app = await startMainApp(t, { config, clientLog: logText(login(), enter('Clearfell'), levelUp('Hero', 90)) });
  assert.deepEqual(app.readConfig().characterProgress.hero, PROGRESS.hero);

  const later = (line) => line.replace('10:00:00', '11:30:00');
  await app.gameLogs(...login().map(later), ...enter('The Riverbank').map(later), later(levelUp('Hero', 2)));
  const saved = app.readConfig();
  assert.deepEqual(Object.keys(saved.characterProgress), ['mage'], 'RC15 gave the new character all rewards of the old one');
  assert.deepEqual(Object.keys(saved.verisiumProgressByScope), ['standard|mage']);
  assert.deepEqual(saved.archivedProgress.map(({ name, level, progress }) => [name, level, progress]), [['hero', 90, PROGRESS.hero]], 'Nothing is thrown away');
  const event = app.sentTo('overlay:character-updated').at(-1);
  assert.deepEqual([event.name, event.level, event.startedOver], ['Hero', 2, true]);

  await app.gameLogs(later(levelUp('Hero', 3)));
  assert.equal(app.sentTo('overlay:character-updated').at(-1).startedOver, undefined);
  assert.equal(app.readConfig().archivedProgress.length, 1);
});

test('RC16 the build and the chat of the earlier character are set aside, not shown for the new one', async (t) => {
  const later = (line) => line.replace('10:00:00', '11:30:00');
  const reach = async (level, builds) => {
    const app = await startMainApp(t, {
      files: Object.fromEntries(builds.map((build) => ['builds/Hero.json', build])),
      config: { autoCharacter: { name: 'Hero', level: 90 }, characterProgress: PROGRESS },
      clientLog: logText(login(), enter('Clearfell'), levelUp('Hero', 90)),
    });
    app.pobBridge.saveCharacterMemory('Hero', { goal: 'Stay a Titan' });
    await app.gameLogs(...login().map(later), ...enter('The Riverbank').map(later), later(levelUp('Hero', level)));
    const files = fs.readdirSync(path.join(app.userData, 'builds')).filter((name) => name.startsWith('Hero')).sort();
    return [files.map((name) => name.replace(/-\d+(?=\.bak$)/, '')), app.pobBridge.loadSavedBuild('Hero')?.level ?? null];
  };
  assert.deepEqual(await reach(2, [savedBuild('Hero', { level: 90 })]), [['Hero.json.earlier.bak', 'Hero.memory.json.earlier.bak'], null], 'At the next start RC15 ticked the old rewards again from the old build');
  assert.deepEqual(await reach(2, []), [['Hero.memory.json.earlier.bak'], null]);
  assert.deepEqual(await reach(20, [savedBuild('Hero', { level: 12 })]), [['Hero.json', 'Hero.memory.json'], 12], 'Its own build, imported before the log named it, stays');
});

test('RC16 the backup of an earlier character survives later imports and another character of that name', async (t) => {
  const at = (time) => (line) => line.replaceAll('10:00:00', time);
  const app = await startMainApp(t, {
    files: { 'builds/Hero.json': savedBuild('Hero', { level: 90 }) },
    config: { autoCharacter: { name: 'Hero', level: 90 } },
    clientLog: logText(login(), enter('Clearfell'), levelUp('Hero', 90)),
  });
  const reach = (time, level) => app.gameLogs(...login().map(at(time)), ...enter('The Riverbank').map(at(time)), at(time)(levelUp('Hero', level)));
  const say = (text) => app.pobBridge.saveCharacterMemory('Hero', { chatMessages: [{ role: 'user', text, at: new Date().toISOString() }] });
  const backups = (ext) => fs.readdirSync(path.join(app.userData, 'builds')).filter((name) => name.startsWith(`Hero${ext}`) && name.endsWith('.bak'))
    .map((name) => JSON.parse(fs.readFileSync(path.join(app.userData, 'builds', name), 'utf8')));

  say('The first Hero');
  await reach('11:00:00', 2);
  // An import without skills or gear keeps a copy of the build before it.
  app.pobBridge.saveBuild(savedBuild('Hero', { level: 40 }));
  app.pobBridge.saveBuild({ ...savedBuild('Hero', { level: 41 }), skills: [], equipped: {} });
  say('The second Hero');
  await reach('12:00:00', 50);
  await reach('13:00:00', 3);
  assert.deepEqual(backups('.json').map(({ level }) => level).sort(), [40, 41, 90]);
  assert.deepEqual(backups('.memory.json').map(({ chatMessages }) => chatMessages[0].text).sort(), ['The first Hero', 'The second Hero']);
});

test('RC16 a scanner that holds the files for a moment does not leave the new character with the old chat', async (t) => {
  const app = await startMainApp(t, {
    files: { 'builds/Hero.json': savedBuild('Hero', { level: 90 }), 'builds/Hero.memory.json': { characterName: 'Hero', chatMessages: [{ role: 'user', text: 'Which ring?' }] } },
    config: { autoCharacter: { name: 'Hero', level: 90 } },
    clientLog: logText(login(), enter('Clearfell'), levelUp('Hero', 90)),
  });
  const real = fs.renameSync;
  const tries = {};
  t.mock.method(fs, 'renameSync', (from, to) => {
    const name = path.basename(from);
    if (name.startsWith('Hero') && String(to).endsWith('.bak') && (tries[name] = (tries[name] || 0) + 1) < 4) throw windowsError('EPERM');
    return real(from, to);
  });
  await app.gameLogs(levelUp('Hero', 2).replace('10:00:00', '11:30:00'));
  assert.deepEqual([app.pobBridge.loadSavedBuild('Hero'), app.pobBridge.loadCharacterMemory('Hero').chatMessages], [null, []]);
});

test('RC16 the build and the chat of an earlier character are recognised by their time, when the new one has passed its level', async (t) => {
  const reach = async (importedAt, chatAt, lastSeen) => {
    const app = await startMainApp(t, {
      files: {
        'builds/Hero.json': savedBuild('Hero', { level: 20, build: { importedAt } }),
        'builds/Hero.memory.json': { characterName: 'Hero', updatedAt: chatAt, chatMessages: [{ role: 'user', text: 'Which ring?', at: chatAt }] },
      },
      config: { autoCharacter: { name: 'Hero', level: 60 }, characterLevels: { hero: { level: 60, at: lastSeen } } },
      clientLog: logText(login(), enter('Clearfell'), levelUp('Hero', 25)),
    });
    return [app.pobBridge.loadSavedBuild('Hero')?.level ?? null, app.pobBridge.loadCharacterMemory('Hero').chatMessages.length];
  };
  const [before, after] = ['2026-12-01T12:00:00.000Z', '2026-12-23T12:00:00.000Z'];
  const seen = '2026/12/10 10:00:00';
  assert.deepEqual(await reach(before, before, seen), [null, 0], 'The app was closed until the new character was level 25');
  assert.deepEqual(await reach(after, before, seen), [20, 0], 'The new build with the chat of the earlier character');
  assert.deepEqual(await reach(after, after, seen), [20, 1]);
  assert.deepEqual(await reach(before, before, ''), [20, 1], 'Without a time nobody knows');
});

test('RC16 only a later line with a lower level means a new character', () => {
  const config = { characterLevels: { hero: { level: 50, at: '2026/12/22 10:00:00' } } };
  const seen = (level, now, more = {}) => noteCharacterLevel(config, { name: 'Hero', level, ...more }, now).startedOver;
  assert.equal(seen(49, '2026/12/22 11:00:00'), true);
  assert.equal(seen(51, '2026/12/22 11:00:00'), false);
  assert.equal(seen(12, '2026/12/20 09:00:00'), false, 'An older part of the log is read again');
  assert.equal(seen(12, '2026/12/20 09:00:00', { initial: true }), false);
  assert.equal(noteCharacterLevel({}, { name: 'Hero', level: 5 }, '2026/12/22 11:00:00').startedOver, false);
  assert.equal(noteCharacterLevel({}, { name: 'constructor', level: 5 }, '2026/12/22 11:00:00').startedOver, false);
});

test('RC16 a clock that goes back one hour in the night makes no new character', () => {
  const levels = [['01:10:00', 39], ['01:50:00', 40], ['01:20:00', 41], ['02:10:00', 42]].map(([time, level]) => ({ level, at: `2026/11/01 ${time}` }));
  const config = { characterLevels: { hero: levels[2] } };
  const { startedOver, patch } = noteCharacterLevel(config, { name: 'Hero', level: 42, initial: true, levels }, levels[3].at);
  assert.equal(startedOver, false);
  assert.equal(patch.characterLevels.hero.level, 42);
  const remade = [...levels, { level: 2, at: '2026/11/01 03:00:00' }, { level: 43, at: '2026/11/01 09:00:00' }];
  assert.equal(noteCharacterLevel({ characterLevels: { hero: levels[3] } }, { name: 'Hero', level: 43, initial: true, levels: remade }, '2026/11/01 09:00:00').startedOver, true);
});

test('RC16 a character of the settings of an earlier version is recognised as started over, also when others were played since', () => {
  const later = (config, name, level, more = {}) => {
    const { startedOver, patch } = noteCharacterLevel(config, { name, level, ...more }, '2026/12/22 11:00:00');
    return { startedOver, config: { ...config, ...patch, autoCharacter: { name, level } } };
  };
  const old = { autoCharacter: { name: 'Hero', level: 90 }, characterProgress: PROGRESS };
  const other = later(old, 'Mage', 30);
  assert.equal(later(other.config, 'Hero', 91).startedOver, false);
  assert.equal(later(other.config, 'Hero', 2).startedOver, true, 'Hero was not the last one on screen');

  // Nobody knows whether this line is newer than the settings. The next one while the app runs tells.
  const atStart = later(old, 'Hero', 12, { initial: true });
  assert.equal(atStart.startedOver, false);
  assert.equal(later(atStart.config, 'Hero', 13).startedOver, true);
});

test('RC16 a character that started over does not get back the runestones an old version saved for everybody', () => {
  const config = {
    characterLevels: { hero: { level: 50, at: '2026/12/22 10:00:00' } },
    verisiumProgress: { rune1: { status: 'verified' } },
    verisiumProgressByScope: { 'standard|hero': { rune1: { status: 'verified' } } },
  };
  const { startedOver, patch } = noteCharacterLevel(config, { name: 'Hero', level: 2 }, '2026/12/22 11:00:00');
  assert.equal(startedOver, true);
  assert.deepEqual(readVerisiumScope({ ...config, ...patch }, 'standard|hero'), {});
});

test('RC16 the zones a character visited before the log named it belong to it', async (t) => {
  const visits = ['The Red Vale', 'Clearfell Encampment', 'The Grelwood', 'The Red Vale'];
  const app = await startMainApp(t, { rendererReady: false, clientLog: logText(login(), ...visits.map((name) => enter(name)), levelUp('Hero', 9)) });
  app.send('overlay:renderer-ready');
  const { zonesSinceLogin } = app.sentTo('overlay:character-updated').at(-1);
  assert.deepEqual(zonesSinceLogin, ['Clearfell Encampment', 'The Grelwood', 'The Red Vale'], 'The latest visit counts. RC15 only knew the last zone.');
});

test('RC16 visited zones are kept in the order of the latest visit', async (t) => {
  const app = await startMainApp(t, { config: { characterProgress: PROGRESS } });
  const visit = (...zones) => app.invoke('char-progress:patch', { charKey: 'Hero', patch: { visitedZones: zones } });
  await visit('Mud Burrow');
  await visit('The Grelwood', 'Clearfell');
  assert.deepEqual((await visit('mud burrow')).entry.visitedZones, ['The Grelwood', 'Clearfell', 'mud burrow']);
});

test('RC16 a step the player marks as done is saved for this character, and can be taken back', async (t) => {
  const app = await startMainApp(t, { config: { characterProgress: PROGRESS } });
  const mark = (stepsMarkedDone) => app.invoke('char-progress:patch', { charKey: 'Hero', patch: { stepsMarkedDone } });
  await mark(['Keth', 'The Bone Pits']);
  await app.invoke('char-progress:patch', { charKey: 'Hero', patch: { visitedZones: ['Mud Burrow'] } });
  assert.deepEqual(app.readConfig().characterProgress.hero.stepsMarkedDone, ['Keth', 'The Bone Pits']);
  await mark(['Keth']);
  assert.deepEqual(app.readConfig().characterProgress.hero.stepsMarkedDone, ['Keth']);
});

test('RC16 the arena of a boss that has the name of a town is no safe place', () => {
  assert.deepEqual(['Kingsmarch', 'Ruins of Kingsmarch', 'The Ruins of Kingsmarch'].map(isSafeTownOrHideout), [true, false, false]);
});

// ------------------------------------------------------------------------------------------------------------
// The local API and the player's AI agents
// ------------------------------------------------------------------------------------------------------------
test('RC16 the app also starts when Windows keeps its port, and has the same address the next time', async (t) => {
  for (const [refusedPorts, expected] of [
    [{}, [4829]],
    [{ 4829: 'EACCES' }, [4829, 14829]],
    [{ 4829: 'EADDRINUSE', 14829: 'EACCES' }, [4829, 14829, 24829]],
    [{ 4829: 'EACCES', 14829: 'EACCES', 24829: 'EACCES', 34829: 'EACCES' }, [4829, 14829, 24829, 34829, 0]],
  ]) {
    for (let start = 0; start < 2; start += 1) {
      const app = await startMainApp(t, { refusedPorts });
      assert.deepEqual(app.triedPorts, expected);
      assert.match(await app.invoke('overlay:get-local-api-url'), /^http:\/\/127\.0\.0\.1:\d+$/);
      assert.deepEqual(app.errorBoxes, []);
    }
  }
});

test('RC16 an agent with questions about two characters has to say whose stats it wants', async (t) => {
  const app = await startMainApp(t, {
    config: { autoCharacter: { name: 'Alt', level: 20 } },
    files: Object.fromEntries(['Hero', 'Mage', 'Alt'].map((name) => [`builds/${name}.json`, savedBuild(name)])),
  });
  const asked = [];
  app.pob.answer = async (payload) => { asked.push(payload.queryType); return { ok: true }; };
  const query = async (body) => (await fetch(`http://127.0.0.1:${app.hubServer.address().port}/api/agent/pob/query`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })).json();
  for (const characterName of ['Hero', 'Mage']) app.agentInbox.createQuestion({ feature: 'buildCoach', question: 'What next?', characterName });
  for (const body of [{ queryType: 'stats' }, { queryType: 'skills' }, {}, { queryType: 'nodes', query: 'life', allocatedOnly: true }]) {
    const result = await query(body);
    assert.equal(result.ok, false, `RC15 answered for Alt, whom nobody had asked about (${JSON.stringify(body)})`);
    assert.match(result.error, /characterName.*Hero.*Mage|characterName.*Mage.*Hero/);
  }
  assert.deepEqual(asked, []);
  assert.equal((await query({ queryType: 'stats', characterName: 'Mage' })).characterName, 'Mage');
  assert.equal((await query({ queryType: 'uniques', query: 'life' })).ok, true, 'Uniques are the same for everybody');
});

test('RC16 a saved build that Windows holds is reported in plain words', async (t) => {
  const app = await startMainApp(t, { files: { 'builds/Hero.json': savedBuild('Hero') } });
  app.pob.answer = async () => ({ ok: true });
  const realRead = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (target, ...rest) => { if (/builds[\\/]Hero\.json$/.test(String(target))) throw windowsError('EBUSY'); return realRead(target, ...rest); });
  for (const channel of ['pob:engine-lab-report', 'pob:engine-query', 'pob:export-build-planner']) {
    const result = await app.invoke(channel, { characterName: 'Hero' });
    assert.equal(result.ok, false, channel);
    assert.ok(result.error && !/EBUSY|undefined|import your character/i.test(result.error), `RC15 asked for another import (${channel}: ${result.error})`);
  }
  t.mock.restoreAll();
  assert.equal((await app.invoke('pob:engine-query', { rawXml: pobXml({ name: 'Hero' }), queryType: 'stats' })).ok, true);
});

// ------------------------------------------------------------------------------------------------------------
// The diagnostic log that players post in public
// ------------------------------------------------------------------------------------------------------------
test('RC16 ordinary words before a hideout stay readable in a bug report, and a newer Google key does not', () => {
  for (const text of ["it's hideout time", "let's hideout first", "that's hideout music", "my guild's hideout"]) assert.equal(redactText(text), text);
  assert.equal(redactText("stuck in Zed_K's Hideout"), "stuck in [redacted]'s Hideout");
  assert.equal(redactText('key AQ.Ab8RN6_made-up-made-up-made-up is refused'), 'key [redacted-key] is refused');
});

test('RC16 the diagnostic log names no owner of a hideout, and no half names', async (t) => {
  const app = await startMainApp(t, { config: { autoCharacter: { name: 'Hero Of Wraeclast', level: 20 } } });
  await app.gameLogs(login(), enter("Fancyseller's Hideout"));
  app.send('overlay:log-action', { action: 'price:open', detail: { zone: "Fancyseller's Hideout" } });
  // The page sends the whole text of an error. The name lies where the log cuts it off.
  app.send('overlay:log-action', { action: 'page:error', detail: `${'x '.repeat(154)}Hero Of Wraeclast could not be read` });
  const { text } = await app.invoke('overlay:get-diagnostic-log', { currentZone: "Fancyseller's Hideout" });
  assert.doesNotMatch(text, /Fancyseller/i);
  assert.match(text, /\[REDACTED_NAME\]'s Hideout/);
  assert.doesNotMatch(text, /Hero|Wraeclast could/i, 'RC15 kept the first half of a name that was cut in two');

  const log = new DiagnosticLogRecorder();
  log.record('log', 'zone:changed', { zone: 'Felled Hideout' });
  assert.match(log.buildBundle({}).text, /Felled Hideout/, 'The name of a hideout itself is nobody\'s name');
});

test('RC16 no character name this PC has ever saved is in the diagnostic log', async (t) => {
  const app = await startMainApp(t, {
    config: { characterLevels: { oldname: { level: 40, at: '' } }, archivedProgress: [{ name: 'gonename', level: 90, progress: null, verisium: {} }] },
  });
  await app.gameLogs(login(), enter('Clearfell'));
  app.send('overlay:log-action', { action: 'note', detail: 'Oldname and Gonename were here' });
  assert.doesNotMatch((await app.invoke('overlay:get-diagnostic-log', {})).text, /oldname|gonename/i);
  assert.match(logLine('x'), /Client/);
});

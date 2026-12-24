'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const isolated = require('./helpers/isolated-env');

const { startMainApp } = require('./helpers/main-app');
const { ClientLogWatcher, parseCharacterLevelLine, parseQuestAndBuffEventLine, parseZoneFromLine } = require('../overlay/client-log');
const { isCharacterSelectOrLoginBoundary, parseVerisiumLine, scanClientLogForVerisium } = require('../overlay/verisium-tracker');

// The formats below are those of the real game log.
const line = (message, level = 'INFO') => `2026/12/22 10:00:00 123456 cffb0734 [${level} Client 4242] ${message}`;
const withoutTimestamp = (text) => text.replace(/^.*?(?=\[(?:INFO|DEBUG) Client)/, '');
const login = () => [line('Async connecting to lon01.login.pathofexile2.com:21269'), line('Connected to lon01.login.pathofexile2.com in 31ms.'), line('[SCENE] Set Source [(null)]')];
const enter = (zone) => [
  line('Got Instance Details from login server', 'DEBUG'), line('Connecting to instance server at 10.0.0.1:6112'), line('Connect time to instance server was 12ms', 'DEBUG'),
  line('[SCENE] Set Source [(unknown)]'), line(`[SCENE] Set Source [${zone}]`), line(`: You have entered ${zone}.`),
];
const levelUp = (name, level) => line(`: ${name} (Huntress) is now level ${level}`);
const PASSIVE_BOOK = line(': You have received 2 Weapon Set Passive Skill Points.');
const INSCRIPTION = line("Farrow: These inscriptions... I've never laid eyes on them before.");
const text = (...lines) => lines.flat().map((l) => `${l}\r\n`).join('');

const characters = (app) => app.sentTo('overlay:character-updated');
const rewards = (app) => app.sentTo('overlay:quest-progress').map((e) => [e.rewardId, e.characterName, e.unverifiedCharacter]);

test('RC14 a disconnect keeps the character and only marks it as unconfirmed until the log names it again', async (t) => {
  const app = await startMainApp(t, {
    config: { autoCharacter: { name: 'Hero', level: 10, className: 'Huntress', furthestAct: 'Act 3' } },
    clientLog: text(login(), enter('Hunting Grounds'), levelUp('Hero', 12)),
  });
  assert.deepEqual(characters(app), [{ name: 'Hero', level: 12, className: 'Huntress', furthestAct: 'Act 3', initial: true, identityConfirmed: true, zonesSinceLogin: ['Hunting Grounds'] }]);

  await app.gameLogs(line('Abnormal disconnect: An unexpected disconnection occurred.'), login());
  const lost = characters(app).at(-1); // RC13 sent null here, which also cleared the loaded build
  assert.deepEqual([lost.name, lost.level, lost.furthestAct], ['Hero', 12, 'Act 3']);
  assert.deepEqual([lost.identityConfirmed, lost.identityLost, lost.reason], [false, true, 'character-select']);
  const saved = app.readConfig().autoCharacter;
  assert.deepEqual([saved.name, saved.identityConfirmed, saved.identityLost], ['Hero', false, undefined]);

  const before = characters(app).length;
  await app.gameLogs(enter('Clearfell Encampment'));
  assert.equal(app.sentTo('overlay:zone-changed').at(-1).zone, 'Clearfell Encampment');
  assert.equal(characters(app).length, before);

  await app.gameLogs(levelUp('Hero', 13));
  const back = characters(app).at(-1);
  assert.deepEqual([back.name, back.level, back.identityConfirmed, back.identityLost, back.reason], ['Hero', 13, true, undefined, undefined]);
});

test('RC14 returning to character select is noticed, changing areas is not mistaken for it', async (t) => {
  const app = await startMainApp(t, { clientLog: text(login(), enter('Clearfell'), levelUp('Hero', 12)) });
  await app.gameLogs(enter('The Grelwood'), enter('Clearfell Encampment'), line('Got Instance Details from login server', 'DEBUG'));
  await app.gameLogs(line('#Troll: Async connecting to lon01.login.pathofexile2.com:21269'), line('&Guildie: Abnormal disconnect'));
  assert.equal(characters(app).length, 1);
  assert.equal(app.logWatcher.character.name, 'Hero');

  await app.gameLogs(login()); // the only trace a normal return to character select leaves
  assert.equal(characters(app).at(-1).identityConfirmed, false);
});

test('RC14 a reward after a character switch goes to the new character, with and without timestamps', async (t) => {
  for (const format of [(l) => l, withoutTimestamp]) {
    const app = await startMainApp(t, { clientLog: text(login(), enter('Hunting Grounds'), levelUp('Hero', 12)) });
    await app.gameLogs([...login(), ...enter('Hunting Grounds'), PASSIVE_BOOK].map(format));
    assert.deepEqual(rewards(app), [['a1_crowbell_sp', '', true]], 'RC13 credited Hero');
    await app.gameLogs([...enter('Freythorn'), levelUp('Alt', 11)].map(format));
    assert.deepEqual(rewards(app).slice(1), [['a1_crowbell_sp', 'Alt', false]], 'It is not lost either: the next level-up tells whose it was');
    assert.equal(characters(app).at(-1).name, 'Alt');
    await app.gameLogs([...enter('Hunting Grounds'), PASSIVE_BOOK].map(format));
    assert.deepEqual(rewards(app).slice(2), [[undefined, 'Alt', false]]);
    assert.equal(app.sentTo('overlay:quest-progress').at(-1).kind, 'reward-prompt', 'A second book cannot give the same reward twice');
  }
});

test('RC14 a reward is credited to nobody when the player leaves again before the log names a character', async (t) => {
  const app = await startMainApp(t, { clientLog: text(login(), enter('Hunting Grounds'), levelUp('Hero', 12)) });
  await app.gameLogs(login(), enter('Hunting Grounds'), PASSIVE_BOOK, login(), enter('Clearfell'), levelUp('Hero', 13));
  assert.deepEqual(rewards(app), [['a1_crowbell_sp', '', true]]);
});

test('RC14 another player levelling up never becomes the tracked character', async (t) => {
  const app = await startMainApp(t, { clientLog: text(login(), enter('Clearfell'), levelUp('Hero', 12)) });
  await app.gameLogs(levelUp('Friend', 40));
  await app.gameLogs(enter('Hunting Grounds'), PASSIVE_BOOK);
  assert.deepEqual(rewards(app), [['a1_crowbell_sp', 'Hero', false]], 'RC13 credited the friend');
  assert.equal(characters(app).length, 1);

  // After a login nobody is known yet, but a player who joined the area is somebody else.
  await app.gameLogs(login(), enter('Clearfell'), line(': Friend has joined the area.'), levelUp('Friend', 41));
  assert.equal(app.logWatcher.character, null);
  await app.gameLogs(levelUp('Hero', 13));
  assert.equal(characters(app).at(-1).name, 'Hero');

  // A friend who was there first can only be recognized later.
  await app.gameLogs(login(), enter('Clearfell'), levelUp('Stranger', 50));
  assert.equal(characters(app).at(-1).name, 'Stranger');
  await app.gameLogs(line(': Stranger has left the area.'));
  assert.deepEqual([characters(app).at(-1).identityConfirmed, characters(app).at(-1).reason], [false, 'other-player']);
  await app.gameLogs(levelUp('Hero', 14));
  assert.deepEqual([characters(app).at(-1).name, characters(app).at(-1).identityConfirmed], ['Hero', true]);
});

test('RC14 in a party the player is found again when a friend levels up first after the login', async (t) => {
  const start = (config, files = {}) => startMainApp(t, { config, files, clientLog: text(login(), enter('Clearfell')) });
  const now = (app) => { const ch = characters(app).at(-1); return ch && [ch.name, ch.level, ch.identityConfirmed]; };
  const party = [login(), enter('Hunting Grounds'), levelUp('Friend', 11), PASSIVE_BOOK];
  const hero = { autoCharacter: { name: 'Hero', level: 12, className: 'Huntress' } };

  // The player's own level-up decides, and the reward earned meanwhile is theirs.
  let app = await start(hero);
  await app.gameLogs(...party);
  assert.deepEqual(now(app), ['Friend', 11, true], 'So far this looks like a character switch');
  await app.gameLogs(levelUp('Hero', 13));
  assert.deepEqual(now(app), ['Hero', 13, true]);
  assert.deepEqual(rewards(app).at(-1), ['a1_crowbell_sp', 'Hero', false]);
  await app.gameLogs(levelUp('Friend', 12), levelUp('Hero', 14));
  assert.deepEqual([now(app), app.readConfig().autoCharacter.name], [['Hero', 14, true], 'Hero']);

  // Only other players leave the area. The character from before the mix-up comes back.
  app = await start(hero);
  await app.gameLogs(...party);
  await app.gameLogs(line(': Friend has left the area.'));
  assert.deepEqual([now(app), app.readConfig().autoCharacter.name], [['Hero', 12, false], 'Hero']);

  // The same with two of them, also when the app was closed in between.
  app = await start(hero);
  await app.gameLogs(...party, levelUp('Stranger', 40), line(': Friend has left the area.'));
  assert.deepEqual(now(app), ['Stranger', 40, true]);
  const { clientLogPath, ...config } = app.readConfig();
  app = await startMainApp(t, { config, clientLog: fs.readFileSync(clientLogPath, 'utf8') });
  await app.gameLogs(line(': Stranger has left the area.'));
  assert.deepEqual([now(app), app.readConfig().autoCharacter.name], [['Hero', 12, false], 'Hero']);
  // At the next login, the character played last is the one to come back to.
  await app.gameLogs(login(), enter('Clearfell'), levelUp('Alt', 3));
  await app.gameLogs(login(), enter('Clearfell'), levelUp('Newcomer', 7));
  await app.gameLogs(line(': Newcomer has left the area.'));
  assert.deepEqual(now(app), ['Alt', 3, false]);

  // An older version may have stored the friend. A character with a saved build on this PC is the player's.
  const saved = { characterName: 'Hero', className: 'Huntress', level: 12, parserVersion: 2, saveRev: 1, pobQuestBuffs: [], skills: [], equipped: {} };
  app = await start({ autoCharacter: { name: 'Friend', level: 10, className: 'Huntress' } }, { 'builds/Hero.json': saved });
  await app.gameLogs(...party, levelUp('Hero', 13));
  assert.deepEqual(now(app), ['Hero', 13, true]);
  // The same when the build was imported before the log had named its character.
  const unnamed = { ...saved, characterName: 'Huntress #1234', pobCharacterHash: crypto.createHash('sha1').update('Hero').digest('hex') };
  app = await start({}, { 'builds/Huntress.json': unnamed });
  await app.gameLogs(...party, levelUp('Hero', 13));
  assert.deepEqual(now(app), ['Hero', 13, true]);

  // Nothing is known about either name: the first one counts until the area tells them apart.
  app = await start({});
  await app.gameLogs(...party, levelUp('Hero', 13), enter('Freythorn'));
  assert.deepEqual(now(app), ['Friend', 11, true]);
  await app.gameLogs(line(': Friend has joined the area.'));
  assert.deepEqual(now(app), ['Hero', 13, true]);
  assert.deepEqual(rewards(app).at(-1), ['a1_crowbell_sp', 'Hero', false], 'The reward moves along');
});

test('RC14 the history scan finds what a character did although a friend levelled up first', async (t) => {
  const logPath = path.join(fs.mkdtempSync(path.join(isolated.root, 'party-scan-')), 'Client.txt');
  const scan = (...lines) => {
    fs.writeFileSync(logPath, text(...lines));
    return scanClientLogForVerisium(logPath, { characterName: 'Hero' });
  };
  const shared = [login(), enter('Hunting Grounds'), levelUp('Friend', 11), INSCRIPTION];
  const own = await scan(...shared, levelUp('Hero', 13));
  assert.equal(own.targetCharFound, true);
  assert.deepEqual(Object.values(own.detected).map((find) => find.character), Object.keys(own.detected).map(() => 'Hero'));
  assert.ok(Object.keys(own.detected).length > 0, 'the rune stone of this zone');
  const foreign = await scan(...shared, login(), enter('Clearfell'), levelUp('Hero', 13));
  assert.deepEqual([foreign.targetCharFound, Object.keys(foreign.detected)], [true, []], 'That login may have been another character');
});

test('RC14 the character is kept when the log is missing or replaced and forgotten only for a different log file', async (t) => {
  const app = await startMainApp(t, { clientLog: text(login(), enter('Clearfell'), levelUp('Hero', 12)) });
  fs.writeFileSync(app.logPath, text(enter('The Grelwood')));
  await app.logWatcher._poll();
  assert.deepEqual([characters(app).at(-1).name, characters(app).at(-1).identityConfirmed], ['Hero', false]);
  fs.unlinkSync(app.logPath);
  await app.logWatcher._poll();
  assert.deepEqual([characters(app).at(-1).name, characters(app).at(-1).reason], ['Hero', 'source-lost']);

  const other = path.join(app.dir, 'other', 'Client.txt');
  fs.mkdirSync(path.dirname(other));
  fs.writeFileSync(other, text(login(), enter('Freythorn')));
  await app.invoke('overlay:save-client-config', { clientLogPath: other });
  await app.waitFor(() => app.sentTo('overlay:zone-changed').at(-1).zone === 'Freythorn', 'the other log');
  assert.equal(characters(app).at(-1), null);
  assert.equal(app.readConfig().autoCharacter, null);
});

test('RC14 listeners hear about an unknown character before they hear about the zone', async (t) => {
  const dir = fs.mkdtempSync(path.join(isolated.root, 'log-order-'));
  const logPath = path.join(dir, 'Client.txt');
  const watcher = new ClientLogWatcher(logPath);
  watcher._resolveFilePath = async () => (fs.existsSync(logPath) ? logPath : null);
  t.after(() => watcher.stop());
  const events = [];
  watcher.on('character-reset', (e) => events.push(e.reason));
  watcher.on('zone', (e) => events.push(e.zone));
  watcher.on('character', (e) => events.push(e.name));

  await watcher.start();
  fs.writeFileSync(logPath, text(enter('Clearfell')));
  await watcher._poll();
  assert.deepEqual(events.splice(0), ['no-log', 'discovered-unverified', 'Clearfell'], 'RC13 sent the reset last, which cleared the zone again');
  await watcher.start();
  assert.deepEqual(events.splice(0), ['startup-unverified']);
  fs.appendFileSync(logPath, text(levelUp('Hero', 12)));
  await watcher._poll();
  assert.deepEqual(events.splice(0), ['Hero', 'Clearfell']);
  fs.appendFileSync(logPath, text(login(), enter('Freythorn')));
  await watcher._poll();
  assert.deepEqual(events.splice(0), ['character-select', 'Freythorn']);
});

test('RC14 the history scan and the live watcher read every line the same way', async () => {
  const dir = fs.mkdtempSync(path.join(isolated.root, 'log-scan-'));
  const scan = (lines, options) => {
    const file = path.join(dir, `${Math.random()}.txt`);
    fs.writeFileSync(file, text(lines));
    return scanClientLogForVerisium(file, options);
  };
  for (const format of [(l) => l, withoutTimestamp]) {
    // Hero returns to character select, and Alt finds the inscriptions before its first level-up.
    const lines = [levelUp('Hero', 12), enter('Clearfell'), login(), enter('The Grim Tangle'), INSCRIPTION, levelUp('Alt', 9)].flat().map(format);
    const hero = await scan(lines, { characterName: 'Hero' });
    assert.deepEqual([hero.detected, hero.visitedZones, hero.targetCharFound], [{}, [], true]);
    const alt = await scan(lines, { characterName: 'Alt' });
    assert.deepEqual([alt.detected.v_a1_grim_tangle.status, alt.detected.v_a1_grim_tangle.character], ['auto', 'Alt']);
    const everyone = await scan(lines);
    assert.equal(everyone.detected.v_a1_grim_tangle.character, 'Alt');
  }
  const party = [levelUp('Hero', 12), levelUp('Friend', 40), enter('The Grim Tangle'), INSCRIPTION].flat();
  assert.equal((await scan(party, { characterName: 'Hero' })).detected.v_a1_grim_tangle?.status, 'auto', 'RC13 filed it under the friend');
  assert.equal((await scan([enter('The Grim Tangle'), INSCRIPTION].flat())).detected.v_a1_grim_tangle.character, null);

  // Lines of any other level, player chat and text without the engine prefix mean nothing to either of them.
  for (const [parse, message] of [
    [parseZoneFromLine, ': You have entered Clearfell.'],
    [parseCharacterLevelLine, ': Hero (Huntress) is now level 12'],
    [(l) => parseQuestAndBuffEventLine(l, 'Hunting Grounds'), ': You have received 2 Passive Skill Points.'],
    [(l) => parseVerisiumLine(l, 'The Grim Tangle'), "Farrow: These inscriptions... I've never laid eyes on them before."],
    [(l) => isCharacterSelectOrLoginBoundary(l) || null, 'Async connecting to lon01.login.pathofexile2.com:21269'],
  ]) {
    assert.ok(parse(line(message)), message);
    assert.ok(parse(withoutTimestamp(line(message))), message);
    for (const other of [line(message, 'DEBUG'), withoutTimestamp(line(message, 'DEBUG')), line(`#Troll: ${message}`), message]) assert.equal(parse(other), null, other);
  }
});

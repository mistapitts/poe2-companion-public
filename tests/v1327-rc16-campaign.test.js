'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const isolated = require('./helpers/isolated-env');

const { ClientLogWatcher, findClientLogPath, parseQuestAndBuffEventLine } = require('../overlay/client-log');
const { CharacterTracker } = require('../overlay/client-log-lines');
const { matchRuneshapeTomeOcr, scanClientLogForVerisium } = require('../overlay/verisium-tracker');
const { POB_READY, enter, levelUp, logLine, logText, login, openPage, savedBuild } = require('./helpers/renderer-page');

const REPO = path.resolve(__dirname, '..');
const ALL_ZONES = JSON.parse(fs.readFileSync(path.join(REPO, 'kb', 'campaign_zones.json'), 'utf8')).zones;
const page = vm.createContext({ window: {} });
vm.runInContext(fs.readFileSync(path.join(REPO, 'overlay', 'renderer', 'guide.js'), 'utf8'), page);
const GUIDE = page.window.POE2_GUIDE;

const PASSIVE_BOOK = logLine(': You have received 2 Passive Skill Points.');
const INSCRIPTION = logLine("Farrow: These inscriptions... I've never laid eyes on them before.");
const RUNESTONE_NEAR = logLine('Farrow: Stay sharp. A runestone is close.');
const WHISPER = logLine('@From Buyer: Hi, I would like to buy your Old Crown listed for 5 exalted in Standard (stash tab "Shop"; position: left 1, top 1)');
const joined = (name) => logLine(`: ${name} has joined the area.`);
const at = (time, ...lines) => lines.flat().map((line) => line.replace('2026/12/22 10:00:00', time));

let folders = 0;
const newFolder = () => {
  const dir = path.join(isolated.root, `campaign-${folders += 1}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
const writeLog = (file, ...lines) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, logText(...lines));
  return file;
};
const append = (file, ...lines) => fs.appendFileSync(file, logText(...lines));
const EVENTS = ['character', 'character-reset', 'zone', 'whisper', 'trade-action', 'quest-progress', 'verisium', 'login-ended', 'game-language'];

/** The real watcher on a log with these lines, and everything it sends. */
async function watch(t, { lines = [], file = path.join(newFolder(), 'Client.txt'), exe = null, options = {} } = {}) {
  if (lines.length) writeLog(file, ...lines);
  const watcher = new ClientLogWatcher(file, exe, options);
  t.after(() => watcher.stop());
  const events = [];
  for (const type of EVENTS) watcher.on(type, (event, info) => events.push({ type, event, info }));
  const of = (type) => events.filter((e) => e.type === type);
  return { watcher, file, events, of, last: (type) => of(type).at(-1) };
}

// ------------------------------------------------------------------------------------------------------------
// Client.txt
// ------------------------------------------------------------------------------------------------------------
test('RC16 refreshNow tells every line that is in the log at once, also while a poll is running', async (t) => {
  const { watcher, file, last } = await watch(t, { lines: [login(), enter('Clearfell Encampment')] });
  await watcher.start();
  append(file, enter('Clearfell'));
  await watcher.refreshNow();
  assert.equal(last('zone').event.zone, 'Clearfell');

  // The running poll has already looked at the file when the next line is written.
  const { open } = fs.promises;
  let release;
  const isHeld = new Promise((resolve) => { release = resolve; });
  const mock = t.mock.method(fs.promises, 'open', async (...args) => {
    const handle = await open.apply(fs.promises, args);
    const stat = await handle.stat();
    await isHeld;
    return { stat: async () => stat, read: (...rest) => handle.read(...rest), close: () => handle.close() };
  }, { times: 1 });
  const running = watcher._poll();
  await new Promise((resolve) => { setTimeout(resolve, 30); });
  append(file, enter('The Grelwood'));
  const refreshed = watcher.refreshNow();
  release();
  await Promise.all([running, refreshed]);
  mock.mock.restore();
  assert.equal(last('zone').event.zone, 'The Grelwood');

  // More than one read of the watcher.
  append(file, Array.from({ length: 9000 }, (_, i) => logLine(`#Trader: message number ${i} about nothing in particular`)), enter('The Red Vale'));
  await watcher.refreshNow();
  assert.equal(last('zone').event.zone, 'The Red Vale');
});

test('RC16 refreshNow never fails and never waits for a log that is not there', async (t) => {
  const { watcher, file } = await watch(t, { lines: [enter('Clearfell')] });
  await watcher.refreshNow(); // not started yet
  await watcher.start();
  fs.rmSync(file);
  await watcher.refreshNow();
  watcher.stop();
  await watcher.refreshNow();
});

test('RC16 refreshNow also reads a log that was emptied and is shorter now', async (t) => {
  const { watcher, file, last } = await watch(t, { lines: [login(), enter('Clearfell'), enter('Clearfell Encampment')] });
  await watcher.start();
  writeLog(file, enter('The Grelwood'));
  await watcher.refreshNow();
  assert.equal(last('zone').event.zone, 'The Grelwood');
});

test('RC16 the log of a game in another language is told once, an English one never', async (t) => {
  const german = [logLine('[SCENE] Set Source [Lager am Klarfell-Übergang]'), logLine(': Hero (Zauberin) ist jetzt Stufe 12')];
  const { watcher, file, of } = await watch(t, { lines: german });
  await watcher.start();
  assert.deepEqual(of('game-language').map(({ event }) => event), [{ english: false }]);
  append(file, german);
  await watcher._poll();
  assert.equal(of('game-language').length, 1);

  for (const foreign of [
    ': Hero (Hechicera) es ahora nivel 12', ': Hero (Sorcière) vient de passer au niveau 12', ': Hero (소서리스)의 레벨이 12이(가) 되었습니다.',
    '@Von Buyer: Hallo', '@De Buyer: Bonjour',
  ]) {
    const other = await watch(t, { lines: [logLine(foreign)] });
    await other.watcher.start();
    assert.equal(other.of('game-language').length, 1, foreign);
  }

  // Names, chat and whispers of players can be in any language.
  const english = await watch(t, {
    lines: [login(), enter('Clearfell'), logLine(': Zoë (Sorceress) is now level 12'), logLine('#Käufer: ist jetzt Stufe 5'), logLine('@From Käufer: Überraschung: ist jetzt Stufe 12'), joined('Мария')],
  });
  await english.watcher.start();
  assert.equal(english.of('game-language').length, 0);
  // Switched to English since then.
  const switched = await watch(t, { lines: [german, login(), enter('Clearfell')] });
  await switched.watcher.start();
  assert.equal(switched.of('game-language').length, 0);
});

test('RC16 the app hears when the game was switched to English', async (t) => {
  const { watcher, file, of } = await watch(t, { lines: [logLine(': Hero (Zauberin) ist jetzt Stufe 12')] });
  await watcher.start();
  append(file, login(), enter('Clearfell'));
  await watcher._poll();
  append(file, enter('The Grelwood'), logLine('@From Buyer: hi'));
  await watcher._poll();
  assert.deepEqual(of('game-language').map(({ event }) => event.english), [false, true]);
});

test('RC16 the character event brings the zones since the login and the time of the line that named the character', async (t) => {
  const { watcher, file, last } = await watch(t, {
    lines: [at('2026/12/21 09:00:00', login(), enter('Ogham Village')), at('2026/12/22 08:00:00', login(), enter('Clearfell Encampment'), enter('The Grelwood'), enter('Clearfell Encampment'), enter('The Red Vale'))],
  });
  await watcher.start();
  assert.equal(last('character'), undefined);
  append(file, at('2026/12/22 08:30:00', levelUp('Hero', 6)), at('2026/12/22 08:45:00', enter('The Grelwood')));
  await watcher._poll();
  const { event, info } = last('character');
  assert.equal(event.name, 'Hero');
  assert.deepEqual(info.zonesSinceLogin, ['Clearfell Encampment', 'The Red Vale', 'The Grelwood'], 'In the order of the latest visit');
  assert.equal(info.now, '2026/12/22 08:30:00', 'Not the time of whatever came after it');

  append(file, at('2026/12/22 09:00:00', login(), enter('Clearfell')), at('2026/12/22 09:10:00', levelUp('Mage', 3)));
  await watcher._poll();
  assert.deepEqual(last('character').info.zonesSinceLogin, ['Clearfell'], 'Zones of the login before belong to somebody else');
});

test('RC16 the log of the installation that is played is found and followed', async (t) => {
  const dir = newFolder();
  const old = writeLog(path.join(dir, 'steam', 'logs', 'Client.txt'), enter('Clearfell'), levelUp('Hero', 5));
  const played = writeLog(path.join(dir, 'standalone', 'logs', 'Client.txt'), enter('Freythorn'), levelUp('Mage', 9));
  const age = (file, minutes) => { const time = new Date(Date.now() - minutes * 60_000); fs.utimesSync(file, time, time); };
  age(old, 60 * 24 * 30);
  assert.equal(findClientLogPath('', '', [old, played]), played, 'The first one of the list is not played any more');
  age(old, 0);
  age(played, 60);
  assert.equal(findClientLogPath('', '', [old, played]), old);

  // The other installation is started while the app is running.
  let exe = path.join(dir, 'steam', 'PathOfExileSteam.exe');
  const { watcher, last, events } = await watch(t, { file: '', exe: async () => exe });
  await watcher.start();
  assert.equal(watcher.filePath, old);
  exe = path.join(dir, 'standalone', 'PathOfExile.exe');
  age(old, 60);
  age(played, 0);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 60_000 });
  events.length = 0;
  await (watcher._followPlayedLog || watcher._poll).call(watcher);
  assert.equal(watcher.filePath, played);
  assert.deepEqual([last('character').event.name, last('zone').event.zone, last('character').event.initial], ['Mage', 'Freythorn', true]);
});

test('RC16 a log chosen by hand stays, whatever else is played', async (t) => {
  const dir = newFolder();
  const chosen = writeLog(path.join(dir, 'chosen', 'Client.txt'), enter('Clearfell'));
  writeLog(path.join(dir, 'game', 'logs', 'Client.txt'), enter('Freythorn'));
  fs.utimesSync(chosen, new Date(0), new Date(1000));
  const { watcher } = await watch(t, { file: chosen, exe: async () => path.join(dir, 'game', 'PathOfExile.exe') });
  await watcher.start();
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 60_000 });
  await (watcher._followPlayedLog || watcher._poll).call(watcher);
  assert.equal(watcher.filePath, chosen);
});

test('RC16 a folder can be entered as the place of Client.txt', async (t) => {
  const game = newFolder();
  const file = writeLog(path.join(game, 'logs', 'Client.txt'), enter('Clearfell'));
  assert.equal(findClientLogPath(file, '', []), file);
  assert.equal(findClientLogPath(path.dirname(file), '', []), file);
  assert.equal(findClientLogPath(game, '', []), file);
  assert.equal(findClientLogPath(newFolder(), '', []), null, 'A folder without a log is no log');
  const { watcher, last } = await watch(t, { file: game });
  await watcher.start();
  append(file, enter('Freythorn'));
  await watcher._poll();
  assert.equal(last('zone').event.zone, 'Freythorn');
});

test('RC16 a log that could not be read at the start does not replay its past as news', async (t) => {
  const past = [login(), enter('Hunting Grounds'), levelUp('Hero', 9), WHISPER, PASSIVE_BOOK, INSCRIPTION];
  const { watcher, file, of, last } = await watch(t, { lines: past });
  const { openSync } = fs;
  const locked = t.mock.method(fs, 'openSync', (target, ...rest) => {
    if (target === file) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
    return openSync(target, ...rest);
  });
  await watcher.start();
  locked.mock.restore();
  await watcher._poll();
  assert.deepEqual([of('whisper').length, of('quest-progress').length, of('verisium').length], [0, 0, 0]);
  assert.deepEqual([last('character').event.name, last('character').event.initial, last('zone').event.zone], ['Hero', true, 'Hunting Grounds']);
  append(file, WHISPER, PASSIVE_BOOK);
  await watcher._poll();
  assert.deepEqual([of('whisper').length, of('quest-progress').length], [1, 1], 'What is written from now on is news');
  assert.equal(last('quest-progress').event.characterName, 'Hero');
});

test('RC16 a character that was once seen as another player is recognised when it is played', async (t) => {
  const { watcher, file, last, of } = await watch(t, { lines: [login(), enter('Clearfell'), levelUp('Hero', 9), joined('Ranger')] });
  await watcher.start();
  append(file, levelUp('Ranger', 30));
  await watcher._poll();
  assert.equal(last('character').event.name, 'Hero', 'In the party it stays another player');

  // Now somebody plays Ranger on this computer.
  append(file, login(), enter('Freythorn'), levelUp('Ranger', 31), enter('Hunting Grounds'), levelUp('Ranger', 32), PASSIVE_BOOK);
  await watcher._poll();
  assert.equal(last('character').event.name, 'Ranger');
  assert.deepEqual(of('quest-progress').map(({ event }) => [event.characterName, event.unverifiedCharacter]), [['Ranger', false]]);

  // One who has a saved build here needs no second level-up.
  const known = new CharacterTracker({ isOwn: (name) => name === 'ranger' });
  for (const line of [joined('Ranger'), login()[0], levelUp('Ranger', 31)]) known.read(line.replace(/^.*?\] /, ''));
  assert.equal(known.character?.name, 'Ranger');
});

test('RC16 a friend of an earlier login who levels up next to the player is still not the player', () => {
  const tracker = new CharacterTracker();
  const read = (...lines) => lines.flat().forEach((line) => tracker.read(line.replace(/^.*?\] /, '')));
  read(enter('Clearfell'), levelUp('Hero', 9), joined('Friend'), login(), enter('Freythorn'), levelUp('Friend', 40));
  assert.equal(tracker.character, null);
  read(levelUp('Hero', 10));
  assert.equal(tracker.character.name, 'Hero');
});

test('RC16 a passive book is credited to a zone only when no other book can be meant', async (t) => {
  const play = async (lines, collected) => {
    const { watcher, file, of } = await watch(t, { lines: [login(), enter('The Ziggurat Refuge'), levelUp('Hero', 40)], options: { collectedRewards: () => collected } });
    await watcher.start();
    append(file, ...lines);
    await watcher._poll();
    return of('quest-progress').map(({ event }) => event.rewardId || event.kind);
  };
  const [jungle, aggorat] = [enter('Jungle Ruins'), enter('Aggorat')];
  assert.deepEqual(await play([jungle, aggorat, PASSIVE_BOOK], []), ['reward-prompt'], 'It may be the one from Jungle Ruins');
  assert.deepEqual(await play([jungle, aggorat, PASSIVE_BOOK], ['a3_silverfist_sp']), ['a3_sacrificial_sp']);
  assert.deepEqual(await play([jungle, PASSIVE_BOOK, aggorat, PASSIVE_BOOK], []), ['a3_silverfist_sp', 'a3_sacrificial_sp']);
  assert.deepEqual(await play([aggorat, PASSIVE_BOOK], []), ['a3_sacrificial_sp']);
});

test('RC16 the end of Act 1 leads to the first zone of Act 2', () => {
  for (const text of ['The Hooded One: Count Geonor is dead.', 'The Hooded One: We must return to Clearfell.']) {
    const event = parseQuestAndBuffEventLine(logLine(text), 'Ogham Manor');
    assert.deepEqual([event.completedZone, event.nextZone], ['Ogham Manor', 'Vastiri Outskirts'], text);
  }
});

// ------------------------------------------------------------------------------------------------------------
// Whose reward is it?
// ------------------------------------------------------------------------------------------------------------
const openParty = (t, config = {}) => openPage(t, {
  answers: POB_READY, files: { 'builds/Hero.json': savedBuild('Hero') }, config: { pobLabAutoMode: 'manual', ...config }, clientLog: logText(login()),
});
async function playLines({ app, idle }, ...lines) {
  for (const line of lines.flat()) { await app.gameLogs(line); await idle(); }
}
const runestonesOf = (app, name) => {
  const scope = Object.entries(app.readConfig().verisiumProgressByScope || {}).find(([key]) => key.endsWith(`|${name}`));
  return Object.fromEntries(Object.entries(scope?.[1] || {}).map(([id, record]) => [id, record.status]));
};

test('RC16 a correction of the character keeps the better status of a runestone and the campaign step', async (t) => {
  const party = await openParty(t);
  await playLines(party, enter('Hunting Grounds'), levelUp('Hero', 11), RUNESTONE_NEAR);
  const stone = 'v_a1_hunting_grounds';
  assert.equal(runestonesOf(party.app, 'hero')[stone], 'nearby');
  const stepOf = (name) => party.app.readConfig().characterProgress?.[name]?.questProgressOrder || 0;
  const stepBefore = stepOf('hero');

  await playLines(party, login(), enter('Hunting Grounds'), levelUp('Friend', 41), INSCRIPTION);
  assert.equal(runestonesOf(party.app, 'friend')[stone], 'auto', 'For now the friend looks like the player');
  await party.app.invoke('char-progress:patch', { charKey: 'friend', patch: { addVisitedZones: ['Ogham Farmlands'], questProgressOrder: 11 } });
  await playLines(party, levelUp('Hero', 12));
  assert.equal(runestonesOf(party.app, 'hero')[stone], 'auto');
  assert.ok(stepBefore < 11);
  assert.equal(stepOf('hero'), 11);
  assert.deepEqual(runestonesOf(party.app, 'friend'), {}, 'And nothing of it stays with the friend');
  assert.equal(stepOf('friend'), 0);
});

test('RC16 a correction never lowers what the player already has', async (t) => {
  const party = await openParty(t);
  await playLines(party, enter('Hunting Grounds'), levelUp('Hero', 11), INSCRIPTION);
  await party.app.invoke('char-progress:patch', { charKey: 'hero', patch: { questProgressOrder: 20 } });
  await playLines(party, login(), enter('Hunting Grounds'), levelUp('Friend', 41), RUNESTONE_NEAR);
  await party.app.invoke('char-progress:patch', { charKey: 'friend', patch: { questProgressOrder: 9 } });
  await playLines(party, levelUp('Hero', 12));
  assert.equal(runestonesOf(party.app, 'hero').v_a1_hunting_grounds, 'auto');
  assert.equal(party.app.readConfig().characterProgress.hero.questProgressOrder, 20);
});

test('RC16 two scans of one log never give the same find to two characters', async () => {
  const scan = async (lines, characterName) => {
    const file = writeLog(path.join(newFolder(), 'Client.txt'), ...lines);
    return Object.keys((await scanClientLogForVerisium(file, { characterName })).detected);
  };
  // Only a later login shows that Friend is somebody else.
  const lines = [login(), enter('The Grim Tangle'), levelUp('Hero', 9), levelUp('Friend', 40), INSCRIPTION, login(), enter('Clearfell'), joined('Friend'), levelUp('Hero', 10)];
  assert.deepEqual(await scan(lines, 'Friend'), []);
  assert.deepEqual(await scan(lines, 'Hero'), ['v_a1_grim_tangle']);
  // A name that was in a party once still gets the finds of a login of its own.
  const own = [login(), enter('Clearfell'), joined('Friend'), levelUp('Hero', 10), login(), enter('The Grim Tangle'), levelUp('Friend', 41), INSCRIPTION, enter('Clearfell'), levelUp('Friend', 42)];
  assert.deepEqual(await scan(own, 'Friend'), ['v_a1_grim_tangle']);
});

test('RC16 a rune is not verified when "Undiscovered" stands on the line next to its name', () => {
  const names = (text) => matchRuneshapeTomeOcr(text).matched.map(({ name }) => name);
  const [first] = names("Rune of Olroth\nThe Grim Tangle\nRune of Vorana\nPlunder's Point");
  assert.ok(first, 'Names without a mark are verified');
  assert.deepEqual(names(`${first}\nUndiscovered`), []);
  assert.deepEqual(names(`Undiscovered\n${first}`), []);
  assert.deepEqual(names(`${first}\n\n???`), []);
  assert.deepEqual(names(`${first} - Undiscovered`), []);
  assert.deepEqual(names(`${first}\nSomething else\nUndiscovered`), [first]);
});

// ------------------------------------------------------------------------------------------------------------
// The Zone Guide
// ------------------------------------------------------------------------------------------------------------
const zoneOf = (name) => {
  const found = ALL_ZONES.find((zone) => zone.name === name);
  assert.ok(found, name);
  return found;
};
/** What the HUD shows in `zone` to a player who was in `visited` (the latest last). */
const viewIn = (zone, visited, { completed = [], marked = [], step, manual = null } = {}) => GUIDE.resolveSmartZoneView({
  guide: zoneOf(zone),
  allZones: ALL_ZONES,
  charProgress: {
    visitedZones: [...visited, zone],
    completedDialogueZones: completed,
    stepsMarkedDone: marked,
    manualStepOrder: manual,
    questProgressOrder: step ?? Math.max(...[...visited, zone].map((name) => zoneOf(name).stepOrder || 0).filter((order) => order < 59 || visited.includes('Nexus of Nightmare'))),
  },
});
const showsOwnObjective = (view) => !view.isRevisitingEarlier && !view.stageOverride;
const goalOf = (view) => view.stageOverride?.nextZone || view.activeCampaignStep.name;

const ACT2_START = ['The Ardura Caravan', 'Mawdun Quarry', 'Mawdun Mine', "Traitor's Passage", 'The Halani Gates'];
const ACT2_BRANCHES = [['Mastodon Badlands', 'The Bone Pits'], ['Keth', 'The Lost City', 'Buried Shrines'], ['Valley of the Titans', 'The Titan Grotto']];
const ACT4_BRANCHES = [
  ['Isle of Kin', 'Volcanic Warrens'], ['Shrike Island'], ['Abandoned Prison', 'Solitary Confinement'],
];
const DREAMS = ["Asala's Dream", "Doryani's Dream", "Tavakai's Dream"];
const ordersOf = (list) => (list.length < 2 ? [list] : list.flatMap((item, i) => ordersOf(list.filter((_, j) => j !== i)).map((rest) => [item, ...rest])));

test('RC16 the guide shows the objective of every zone in every legal order of the branches', () => {
  for (const [start, branches, town] of [[ACT2_START, ACT2_BRANCHES, 'The Ardura Caravan'], [['Kingsmarch'], ACT4_BRANCHES, 'Kingsmarch'], [['All That Remains', 'Corrupted Expanse'], DREAMS.map((name) => [name]), 'All That Remains']]) {
    for (const order of ordersOf(branches)) {
      const visited = [...start];
      for (const [i, branch] of order.entries()) {
        for (const zone of branch) {
          assert.ok(showsOwnObjective(viewIn(zone, visited)), `${zone} after ${visited.join(' > ')}`);
          visited.push(zone);
        }
        const goal = goalOf(viewIn(town, visited));
        const open = order.slice(i + 1);
        // In town the last branch may still be unfinished, but the ones before it are not.
        if (open.length) assert.ok([branch.at(-1), ...open.map(([first]) => first)].includes(goal), `${town} -> ${goal} after ${visited.join(' > ')}`);
      }
    }
  }
});

test('RC16 Eye of Hinekora comes before Halls of the Dead', () => {
  const visited = ['Kingsmarch', 'Whakapanu Island', 'Singing Caverns', 'Eye of Hinekora'];
  const view = viewIn('Halls of the Dead', visited);
  assert.ok(showsOwnObjective(view));
  assert.equal(view.activeCampaignStep.name, 'Isle of Kin', 'The optional detour keeps the main quest intact');
  assert.equal(goalOf(viewIn('Kingsmarch', [...visited, 'Halls of the Dead', 'Trial of the Ancestors'], { completed: ['Trial of the Ancestors'] })), 'Isle of Kin');
});

test('RC16 a dream or an island that was entered but not finished is not left behind', () => {
  const inDreams = ['All That Remains', 'Corrupted Expanse', ...DREAMS];
  for (const open of DREAMS) {
    const completed = DREAMS.filter((name) => name !== open);
    assert.equal(goalOf(viewIn('Corrupted Expanse', inDreams, { completed })), open);
  }
  assert.equal(goalOf(viewIn('Corrupted Expanse', inDreams, { completed: DREAMS })), "Oriana's Dream");
  assert.equal(goalOf(viewIn('Corrupted Expanse', inDreams)), "Oriana's Dream", 'Without any report the visits have to do');
});

test('RC16 the Act 2 town sends to The Halani Gates by Traitor\'s Passage, and to Keth only after them', () => {
  const visited = ACT2_START.slice(0, 4);
  const view = viewIn('The Ardura Caravan', visited);
  assert.equal(goalOf(view), 'The Halani Gates');
  assert.doesNotMatch(view.stageOverride.objective, /^(?!.*Halani).*Keth/);
  assert.deepEqual([...GUIDE.findZoneRoute({ fromZone: 'The Ardura Caravan', toZone: 'The Halani Gates', allZones: ALL_ZONES }).path], ['The Ardura Caravan', "Traitor's Passage", 'The Halani Gates']);
  assert.ok(ACT2_BRANCHES.some(([first]) => first === goalOf(viewIn('The Ardura Caravan', ACT2_START, { completed: ['The Halani Gates'] }))));
});

test('RC16 a step the player marks as done leads to the next open branch, never past one', () => {
  const branches = [
    ['The Ardura Caravan', 'The Halani Gates', 'Deshar', [['Valley of the Titans', 'The Titan Grotto'], ['Keth', 'The Lost City', 'Buried Shrines'], ['Mastodon Badlands', 'The Bone Pits']]],
    ['Kingsmarch', 'The Black Chambers', 'Arastas', [['Shrike Island'], ['Abandoned Prison', 'Solitary Confinement'], ['Isle of Kin', 'Volcanic Warrens']]],
  ];
  for (const [town, before, after, order] of branches) {
    const visited = [before];
    const marked = [];
    order.forEach((branch, i) => {
      for (const zone of branch) {
        assert.ok(showsOwnObjective(viewIn(zone, visited, { marked })), zone);
        visited.push(zone);
      }
      marked.push(viewIn(town, visited, { marked }).openBranchStep);
      assert.equal(marked.at(-1), branch.at(-1));
      const open = order.slice(i + 1).map(([first]) => first);
      const goal = goalOf(viewIn(town, visited, { marked }));
      assert.ok(open.length ? open.includes(goal) : goal === after, `${branch.at(-1)} -> ${goal}`);
    });
  }
  assert.equal(viewIn('Clearfell Encampment', ['Clearfell']).openBranchStep, null);
});

test('RC16 a town text does not claim that a visited zone is finished', () => {
  const texts = (town, visited) => {
    const { stageOverride } = viewIn(town, visited);
    return `${stageOverride.objective || ''}${stageOverride.requiredObjective || ''}`;
  };
  assert.match(texts('The Hideaway', ['Oriath Harbour', 'Slums of Theopolis', 'The Cisterns']), /\?.*If not, finish/);
  assert.match(texts('Clearfell Encampment', ['The Riverbank', 'Clearfell', 'The Grelwood', 'The Red Vale']), /\bIf\b.*If not, finish/);
  for (const zone of ALL_ZONES) for (const stage of zone.questStages || []) assert.ok(!stage.whenCompleted, `${zone.name}: nothing reports that`);
});

test('RC16 a last campaign step set by hand does not hold the player back after the campaign', () => {
  const visited = [...DREAMS, "Oriana's Dream", 'Domain of the Beast', 'Nexus of Nightmare'];
  const last = zoneOf('Nexus of Nightmare').stepOrder;
  const after = viewIn('The Ziggurat Refuge', visited, { manual: last, step: last });
  assert.equal(after.isRevisitingEarlier, false);
  assert.equal(after.routeToQuest, null);
  assert.equal(after.activeCampaignStep.name, 'The Ziggurat Refuge');
  assert.ok(showsOwnObjective(viewIn('Nexus of Nightmare', visited.slice(0, -1), { manual: last, step: last })), 'Before that it still is the step to do');
  assert.equal(viewIn('Hunting Grounds', ['Clearfell'], { manual: 6 }).activeCampaignStep.stepOrder, 6, 'And any other choice stays');
});

test('RC16 after the campaign the player can still go back step by step', () => {
  const last = zoneOf('Nexus of Nightmare').stepOrder;
  const visited = ['Nexus of Nightmare', 'The Ziggurat Refuge'];
  // The back button takes the step before this one, and a choice of the last step itself no longer holds.
  assert.equal(viewIn('The Ziggurat Refuge', visited, { step: last }).effectiveOrder, last);
  const before = zoneOf('Domain of the Beast').stepOrder;
  assert.equal(viewIn('The Ziggurat Refuge', visited, { manual: before, step: before }).activeCampaignStep.name, 'Domain of the Beast');
});

test('RC16 routes never go through a portal the wrong way', () => {
  const route = (fromZone, toZone) => GUIDE.findZoneRoute({ fromZone, toZone, allZones: ALL_ZONES });
  const toManor = [...route('Clearfell Encampment', 'Ogham Manor').path];
  assert.equal(toManor.at(-2), 'The Manor Ramparts');
  assert.ok(toManor.length > 5, toManor.join(' > '));
  assert.deepEqual([...route('Ogham Manor', 'Clearfell Encampment').path], ['Ogham Manor', 'Clearfell Encampment'], 'The portal to town itself is a way');
  // Every step of an act can be reached from its town.
  for (const [act, town] of Object.entries({ 1: 'Clearfell Encampment', 2: 'The Ardura Caravan', 3: 'Ziggurat Encampment', 4: 'Kingsmarch', 5: 'The Hideaway', 6: 'All That Remains' })) {
    for (const zone of ALL_ZONES) {
      if (zone.act !== Number(act) || !zone.stepOrder || zone.name === town || ['The Riverbank', 'Vastiri Outskirts', 'Sandswept Marsh', 'Oriath Harbour'].includes(zone.name)) continue;
      assert.ok(route(town, zone.name), `${town} -> ${zone.name}`);
    }
  }
});

/** The text of one part of the Guide tab in the real page. */
async function guideText(t, part, config = {}) {
  const opened = await openPage(t, { answers: POB_READY, config: { pobLabAutoMode: 'manual', ...config } });
  await opened.receive('overlay:open-drawer', { tab: 'guide' });
  await opened.click(`.guide-subtab-btn[data-guide-sub="${part}"]`);
  return opened.text('guide-accordion');
}

test('RC16 map pieces count as done once the vault they open is done', async (t) => {
  const unlocks = async (verisiumProgress) => (await guideText(t, 'verisium', { verisiumProgress })).match(/Campaign Unlocks:\s*(\d+ \/ \d+)/)?.[1];
  assert.equal(await unlocks({ v_a4_vault: { status: 'verified', source: 'tome-ocr' } }), '5 / 5');
  assert.equal(await unlocks({ v_a4_vault: { status: 'verified' }, v_a4_isle_of_kin: { status: 'manual_off' } }), '4 / 5', 'What the player took off by hand stays off');
  assert.equal(await unlocks({ v_a4_vault: { status: 'nearby' } }), '0 / 5');
});

// ------------------------------------------------------------------------------------------------------------
// Facts
// ------------------------------------------------------------------------------------------------------------
test('RC16 maps carry the bosses and names the game gives them', () => {
  // An invented name was the name of the map and a rank, or a kind of place and "Map Boss".
  const invented = ALL_ZONES.filter(({ name, act, bossName }) => act === 'Endgame Map' && (/\bBoss\b(?! Gauntlet| \()/.test(bossName) || String(bossName || '').startsWith(`${name} `)));
  assert.deepEqual(invented.map(({ name, bossName }) => `${name}: ${bossName}`), []);
  // The bosses poe2db lists for these Waystone maps.
  for (const [name, boss] of Object.entries({
    Ashlands: 'The Queen of Filth', Asylum: 'Margot, the Castrator', Docks: "Ultor, Reckoning's Hammer", Domes: 'Trividon, the One-Eyed', Mesa: 'Karash, The Dune Dweller',
    Marrow: 'Zar Wali, the Bone Tyrant', Snowfall: 'Thariel, the Umbral Wraith', Septic: 'The Rabid King',
  })) {
    assert.equal(zoneOf(name).bossName, boss);
    assert.equal(zoneOf(name).bossTips.boss, boss, `The tips of ${name} are about another boss`);
  }
  for (const internal of ['Vaal Factory', 'Vaal Foundry', 'Academy', 'Divine Heights', "Kingdom's Edge", 'The Pit Map']) assert.equal(ALL_ZONES.find(({ name }) => name === internal), undefined, internal);
  assert.equal(zoneOf('Molten Vault').act, 'Endgame Map');
  assert.equal(zoneOf('The Molten Vault').act, 3);
});

test('RC16 campaign missions are campaign zones, and the trial and arenas are known by their area names', () => {
  assert.deepEqual(['Forest Outpost', 'Abyssal Depths', 'Vaal Ruins'].map((name) => zoneOf(name).act), [1, 2, 3]);
  assert.equal(zoneOf('Lightless Void').act, 'Endgame Map');
  const known = (name) => ALL_ZONES.find((zone) => [zone.name, ...(zone.aliases || [])].includes(name))?.name;
  assert.equal(known('The Trial of Chaos'), 'The Temple of Chaos');
  assert.equal(known('Verisium Crater'), 'Ruins of Kingsmarch');
  assert.ok(!zoneOf('Ruins of Kingsmarch').isTown);
});

test('RC16 permanent rewards are the ones the game has', () => {
  assert.equal(zoneOf('Isle of Kin').rewards.some(({ permanent }) => permanent), false);
  const boons = zoneOf('Ruins of Kingsmarch').rewards.map(({ id, reward, permanent }) => [id, reward.replace(' (Permanent)', ''), permanent]);
  assert.deepEqual(boons.slice(0, 3), [['eg_olroth_boon', '+1 Weapon Set Passive Skill Point', true], ['eg_vorana_boon', '+5% to all Elemental Resistances', true], ['eg_uhtred_boon', '+10 Spirit', true]]);
  assert.equal(boons[3][0], 'eg_medved_boon');
  const notes = fs.readFileSync(path.join(REPO, 'kb', 'poe2_campaign_buffs.md'), 'utf8');
  const section = (act) => notes.split(/^## /m).find((part) => part.startsWith(`Act ${act} `));
  assert.match(section(5), /Cisterns/);
  assert.ok(section(6) && !/Cisterns/.test(section(6)), 'Act 6 has a section of its own');
  for (const name of ['Olroth', 'Vorana', 'Uhtred', 'Medved']) assert.match(notes, new RegExp(name));
});

test('RC16 zone texts agree with each other', () => {
  const text = (name) => JSON.stringify(zoneOf(name));
  assert.match(text('The Iron Citadel'), /Ancient Crisis Fragment/);
  assert.match(text('The Copper Citadel'), /Faded Crisis Fragment/);
  assert.match(text('The Stone Citadel'), /Weathered Crisis Fragment/);
  assert.equal(zoneOf('Infested Barrens').questStages, undefined);
  for (const zone of ALL_ZONES) {
    const bosses = String(zone.bossName || '').toLowerCase();
    if (zone.act !== 'Endgame Map' || !bosses) continue;
    const named = String(zone.requiredObjective || '').match(/^Defeat (?:the )?([A-Z][\w' -]+?)(?:,| \(| to | and |\.|$)/)?.[1].toLowerCase();
    if (named && !/^(?:map )?boss/.test(named)) assert.ok(bosses.includes(named.split(' ')[0]), `${zone.name}: ${zone.requiredObjective} / ${zone.bossName}`);
  }
});

test('RC16 the trials and rune tables show the numbers of the game', async (t) => {
  const trials = await guideText(t, 'trials');
  assert.match(trials, /10-Room Inscribed Ultimatum \(Area Lv 65\+ or 75\+\)/);
  assert.match(trials, /7-room run only awards points 3–4/);
  assert.match(trials, /continue twice.*different Fate fragment/);
  const effects = Object.fromEntries(GUIDE.FULL_RUNES_SOUL_CORES_CATALOG.flatMap(({ items }) => items.map(({ name, effect }) => [name, effect])));
  assert.match(effects['Iron Rune'], /16% increased Physical/);
  assert.match(effects['Desert / Glacial / Storm Rune'], /\+14% Fire/);
  assert.match(effects['Body / Mind Rune'], /\+30\/60\/75\/90 Maximum Life · Mind: \+20\/30\/40\/50/);
  assert.match(effects['Vision / Inspiration Rune'], /60\/90\/120\/150.*8\/12\/16\/20%/);
  assert.match(effects['Iron Rune'], /14%.*18%.*20%/);
  assert.match(effects['Desert / Glacial / Storm Rune'], /10%.*18%.*22%/);
});

test('RC16 the Regex Creator filters find what their labels say', () => {
  const regexPage = vm.createContext({ window: {} });
  vm.runInContext(fs.readFileSync(path.join(REPO, 'overlay', 'renderer', 'regex-catalog.js'), 'utf8'), regexPage);
  const options = regexPage.window.POE2_REGEX_CATALOG.flatMap(({ subgroups }) => subgroups).flatMap((group) => group.options);
  const finds = (label, line) => new RegExp(options.find((option) => option.label === label).token, 'i').test(line);
  for (const [label, hits, misses] of [
    ['Monster Critical Strikes', ['Monsters have 232% increased Critical Hit Chance', 'Monsters have 38% Critical Damage Bonus'], ['Monsters take 30% reduced Extra Damage from Critical Hits']],
    ['Elemental Damage with Attacks', ['45% increased Elemental Damage with Attacks'], ['Elemental Damage: 12-24 (augmented), 3-61 (augmented)', '+30% of Armour also applies to Elemental Damage']],
    ['+Spirit', ['+42 to Spirit', '50% increased Spirit'], ['Spirit: 100']],
    ['Additional Arrow / Projectile', ['Bow Attacks fire an additional Arrow', 'Bow Attacks have +50% Surpassing chance to fire an additional Projectile'], []],
  ]) {
    for (const line of hits) assert.ok(finds(label, line), `${label}: ${line}`);
    for (const line of misses) assert.ok(!finds(label, line), `${label}: ${line}`);
  }
});

test('RC16 rare endgame boons do not count as missing campaign buffs', async (t) => {
  const buffs = await guideText(t, 'buffs');
  const count = (isCounted) => ALL_ZONES.filter(({ act }) => isCounted(typeof act === 'number')).flatMap(({ rewards = [] }) => rewards).filter(({ permanent }) => permanent).length;
  assert.ok(buffs.includes(`Permanent Campaign Buffs Collected: 0 / ${count((isCampaign) => isCampaign)} · Endgame: 0 / ${count((isCampaign) => !isCampaign)}`), buffs.slice(0, 200));
});

test('The Search counts three independent boss rewards and recognizes later story progress', () => {
  const detours = ['Whakapanu Island', 'Singing Caverns', 'Kedge Bay', "Journey's End", 'Eye of Hinekora', 'Halls of the Dead', 'Trial of the Ancestors'];
  for (const name of detours) assert.ok(GUIDE.OPTIONAL_BRANCH_ZONES.has(name.toLowerCase()), name);
  const two = [...detours, 'Shrike Island', 'Abandoned Prison', 'Solitary Confinement'];
  const marked = ['Singing Caverns', 'Shrike Island', 'Solitary Confinement'];
  const town = viewIn('Kingsmarch', two, { marked });
  assert.match(town.weaponProgress, /2\/3/);
  assert.equal(goalOf(town), 'Isle of Kin');
  assert.match(viewIn('Kingsmarch', two, { marked: ['Shrike Island'] }).weaponProgress, /1\/3/);
  assert.match(viewIn('Arastas', two, { marked }).weaponProgress, /2\/3/);
  assert.ok(showsOwnObjective(viewIn('Arastas', two, { marked })));
  const all = [...two, 'Isle of Kin', 'Volcanic Warrens'];
  const ready = viewIn('Kingsmarch', all, { completed: ['Volcanic Warrens'], marked });
  assert.match(ready.weaponProgress, /3\/3.*Hooded One/);
  assert.equal(goalOf(ready), 'Arastas');
  assert.match(viewIn('Kingsmarch', all).weaponProgress, /Visited.*tick/);
  assert.match(viewIn('Kingsmarch', [...all, 'Arastas']).weaponProgress, /0\/3/);
  for (const gate of ['The Excavation', 'Ngakanu', 'Heart of the Tribe']) {
    const after = viewIn('Kingsmarch', [...all, gate]);
    assert.match(after.weaponProgress, /Completed/);
    assert.equal(goalOf(after), gate);
    for (const branch of ACT4_BRANCHES) assert.match(GUIDE.renderQuestDrops(zoneOf(branch.at(-1)), { visitedZones: [...all, gate] }), /Done · Weapon Piece/);
  }
  const advanced = viewIn('Kingsmarch', ['Shrike Island'], { marked: ['Arastas'] });
  assert.match(advanced.weaponProgress, /Completed/);
  assert.equal(goalOf(advanced), 'The Excavation');
  assert.equal(goalOf(viewIn('The Ardura Caravan', [...ACT2_START, 'The Bone Pits', 'Deshar'])), 'The Spires of Deshar');
  assert.equal(goalOf(viewIn('All That Remains', [...DREAMS, 'Domain of the Beast'])), 'Domain of the Beast');
  assert.equal(goalOf(viewIn('Clearfell Encampment', ['Cemetery of the Eternals', 'Hunting Grounds'])), 'Hunting Grounds');
});

test('Each campaign reminder can close, and inferred checks respect manual corrections', () => {
  const drops = ALL_ZONES.flatMap(z => z.questDrops || []);
  for (const drop of drops) {
    const show = (progress, vault) => GUIDE.renderQuestDrops({ questDrops: [drop] }, progress, vault, true);
    const id = drop.rewardId || drop.checkId;
    if (drop.verisiumId) {
      assert.match(show({}, { [drop.verisiumId]: { status: 'manual' } }), /✓/);
      assert.doesNotMatch(show({}, { [drop.verisiumId]: { status: 'visited' } }), /✓/);
    } else {
      assert.ok(id, drop.item);
      assert.match(show({ checkedRewards: [id] }), /✓/, drop.item);
    }
    if (drop.checkId) assert.match(show({}), /data-pickup=/);
    for (const name of drop.completedByVisit || []) {
      zoneOf(name);
      assert.match(show({ visitedZones: [name] }), /✓/);
      assert.doesNotMatch(show({ visitedZones: [name], uncheckedRewards: [id] }), /✓/);
    }
    if (drop.completedByZone) assert.match(show({ completedDialogueZones: [drop.completedByZone] }), /✓/);
  }
  assert.equal(new Set(drops.map(d => d.checkId).filter(Boolean)).size, drops.filter(d => d.checkId).length);
  const pieces = drops.filter(d => d.item.startsWith('Weapon Piece'));
  assert.equal(pieces.length, 3);
  const view = GUIDE.resolveSmartZoneView({ guide: zoneOf('Kingsmarch'), allZones: ALL_ZONES,
    charProgress: { visitedZones: ['Kingsmarch'], checkedRewards: pieces.map(d => d.checkId) } });
  assert.equal(goalOf(view), 'Arastas');
  assert.equal(drops.filter(d => d.verisiumId?.startsWith('v_a4_') && d.verisiumId !== 'v_a4_vault').length, 4);
});

test('Campaign references agree on penalties, reward amounts, recovery and route prerequisites', async (t) => {
  const text = (name) => JSON.stringify(zoneOf(name));
  const catalog = fs.readFileSync(path.join(REPO, 'kb', 'campaign_zones.json'), 'utf8');
  assert.doesNotMatch(catalog, /verisiumGuide|fragment interaction|Oswald's Hammer|Count's Gate Key|Orok Campfire|\+2 (?:Passive|Skill Points)/i);
  assert.match(text('The Venom Crypts'), /25% Stun.*30% Elemental Ailment.*25% Mana.*Refund Passives.*Campaign Character Bonus.*Check in game/);
  assert.match(text('Whakapanu Island'), /30% increased Armour.*15% of Armour.*12% of Evasion.*12% faster/);
  assert.equal(zoneOf('Whakapanu Island').nextZone, 'Shrike Island');
  assert.match(text('Arastas'), /peaceful.*Servitor Marius.*Missionary Lorandis.*Ctrl-click/);
  assert.match(text('Halls of the Dead'), /\+5 Dexterity.*\+5% Lightning.*\+5% Cold.*\+5% Fire/);
  assert.match(text('Abandoned Prison'), /30% increased Life or Mana Recovery/);
  assert.match(text('The Molten Vault'), /Hammer of Kamasa.*Forgemaster's Bench/);
  assert.match(text('The Ziggurat Refuge'), /−60%.*135%/);
  assert.match(text('Temple of Kopec'), /Temple Door Idol/);
  assert.match(text('Ngakanu'), /Benedictus/);
  assert.match(text('The Azak Bog'), /Soul Core/i);
  assert.match(text("Plunder's Point"), /Dannig.*Makoru/);
  const headers = await guideText(t, 'zones');
  for (const rate of ['0', '−10', '−20', '−30', '−40', '−50', '−60']) assert.ok(headers.includes('Elemental resistances ' + rate + '%'), rate);
  const entries = ['v_a4_isle_of_kin', 'v_a4_whakapanu', 'v_a4_kedge_bay', 'v_a4_shrike_island'];
  for (const status of ['visited', 'manual']) {
    const section = await guideText(t, 'verisium', { verisiumProgress: Object.fromEntries(entries.map(id => [id, { status }])) });
    assert.match(section, status === 'visited' ? /Next Step to Unlock:\s*Isle of Kin/ : /Next Step to Unlock:\s*🏛️ Plunder's Point.*Dannig.*Makoru/);
  }
});

test('Vault evidence distinguishes legacy completion from Act 4 field dialogue, and manual Verisium corrections work both ways', () => {
  const { parseVerisiumLine, mergeEntryStatus } = require('../overlay/verisium-tracker');
  const line = (speech, zone = 'Deserted Post') => parseVerisiumLine('2026/12/01 10:01:00 [INFO Client 1] Farrow: ' + speech, zone);
  assert.equal(line('Best we get a move on soon, eh?').id, 'v_a4_vault');
  assert.equal(line('Best we get a move on soon, eh?').status, 'expedition');
  for (const legacy of ['Lost Catacombs', 'Skull of the Titan', 'Mystic Refuge']) {
    assert.equal(line('Best we get a move on soon, eh?', legacy).status, 'auto');
  }
  for (const speech of ["I'd say we shouldn't linger too long here...", 'I suppose... we could get moving now.', 'Best we get a move on soon, eh? More to come.']) assert.equal(line(speech), null);
  const map = {};
  for (const status of ['manual', 'manual_off', 'manual']) assert.equal(mergeEntryStatus(map, 'v_a4_vault', { status }).status, status);
  assert.equal(mergeEntryStatus(map, 'v_a4_vault', { status: 'visited' }).status, 'manual');
});

test('Pinned zones route through the actual unlock, including map checks before the hand-in', () => {
  const pin = (name, rewards = [], verisiumProgress, visitedZones = []) => GUIDE.resolveSmartZoneView({
    guide: zoneOf(zoneOf(name).act === 4 ? 'Kingsmarch' : 'Ziggurat Encampment'), allZones: ALL_ZONES,
    charProgress: { manualStepOrder: zoneOf(name).stepOrder, checkedRewards: rewards, visitedZones }, verisiumProgress,
  });
  for (const [name, next, reward] of [
    ['The Azak Bog', "Jiquani's Sanctum", 'pickup_large_soul_core'], ['Temple of Kopec', 'Apex of Filth', 'pickup_temple_door_idol'],
    ['Eye of Hinekora', 'Kingsmarch', 'pickup_matiki_rescue'], ['Ngakanu', 'The Excavation'],
  ]) {
    assert.equal(pin(name).stageOverride?.nextZone, next, name);
    if (reward) assert.equal(pin(name, [reward]).stageOverride, null);
  }
  const ids = ['v_a4_isle_of_kin', 'v_a4_whakapanu', 'v_a4_kedge_bay', 'v_a4_shrike_island'];
  const checked = Object.fromEntries(ids.map(id => [id, { status: 'manual' }]));
  const vault = "Plunder's Point";
  assert.equal(pin(vault, [], {}, ['Isle of Kin', 'Whakapanu Island', 'Kedge Bay', 'Shrike Island']).stageOverride.nextZone, 'Isle of Kin');
  assert.equal(pin(vault, [], checked).stageOverride.nextZone, 'Kingsmarch');
  assert.equal(pin(vault, ['pickup_dannig_hand_in'], checked).stageOverride, null);
  const past = GUIDE.findCampaignZone('Past Ziggurat Encampment', ALL_ZONES);
  assert.equal(past.name, 'Ziggurat Encampment (Past)');
  assert.deepEqual([...GUIDE.findZoneRoute({ fromZone: 'Utzaal', toZone: 'Ziggurat Encampment', allZones: ALL_ZONES }).path], ['Utzaal', past.name, 'Ziggurat Encampment']);
});

test('Past and present Ziggurat labels stay distinct through the log reader and guide', () => {
  const { readZone } = require('../overlay/client-log-lines');
  for (const scene of ['[SCENE] Set Source [Past Ziggurat Encampment]', '[LOADING SCREEN] (Ziggurat Encampment (Past)) Duration = 1.1s', ': You have entered Ziggurat Encampment - Past.']) {
    assert.equal(GUIDE.findCampaignZone(readZone(scene), ALL_ZONES)?.name, 'Ziggurat Encampment (Past)');
  }
  assert.equal(readZone('[LOADING SCREEN] (Ziggurat Encampment) Duration = 0.2s'), 'Ziggurat Encampment');
});

test('Weapon Piece clicks and corrections survive a fresh render without counting twice', async t => {
  const opened = await openPage(t, { clientLog: logText(login(), enter('Kingsmarch'), levelUp('Hero', 50)) });
  await opened.receive('overlay:open-drawer', { tab: 'guide' });
  await opened.click('.guide-subtab-btn[data-guide-sub="zones"]');
  const id = 'pickup_weapon_piece_shrike_island';
  for (const checked of [true, false, true]) {
    const box = opened.all('#guide-accordion input').find(input => input.dataset.pickup === id);
    box.checked = checked;
    box.dispatch('change');
    await opened.idle();
    assert.equal(opened.app.readConfig().characterProgress.hero.checkedRewards.includes(id), checked);
    assert.ok(opened.text('zone-widget-body').includes((checked ? '1' : '0') + '/3 Weapon Pieces'));
  }
});

test('The Search respects corrections to log credit, peaceful visits, revisits and the route out of prison', () => {
  const ends = ACT4_BRANCHES.map(branch => branch.at(-1));
  const visit = (charProgress, zone = 'Kingsmarch') => GUIDE.resolveSmartZoneView({ guide: zoneOf(zone), allZones: ALL_ZONES, charProgress });
  const visitedZones = [...ends, 'Arastas', 'Kingsmarch'];
  assert.match(visit({ visitedZones }).weaponProgress, /0\/3/);
  for (const name of ends) assert.doesNotMatch(GUIDE.renderQuestDrops(zoneOf(name), { visitedZones }), /Done · Weapon Piece/);
  const completedDialogueZones = [...ends];
  assert.match(visit({ visitedZones: ['Arastas', ...ends, 'Kingsmarch'], completedDialogueZones }).weaponProgress, /3\/3.*Hooded One/);
  assert.match(visit({ visitedZones: [...visitedZones, 'Shrike Island'], completedDialogueZones }).weaponProgress, /Completed/);
  const corrected = visit({ visitedZones, completedDialogueZones, uncheckedRewards: ['pickup_weapon_piece_isle_of_kin'] });
  assert.match(corrected.weaponProgress, /2\/3/);
  assert.equal(goalOf(corrected), 'Volcanic Warrens');
  const exit = visit({ visitedZones: ends, completedDialogueZones }, 'Solitary Confinement');
  assert.match(exit.routeToQuest.fromHereTip, /Kingsmarch/);
  assert.doesNotMatch(exit.routeToQuest.fromHereTip, /flooded cell/);
});

test('The Runeseeker distinguishes one pickup, the field expedition and the hand-in', async t => {
  const piece = GUIDE.renderQuestDrops(zoneOf('Whakapanu Island'), {}, { v_a4_whakapanu: { status: 'manual' } });
  assert.match(piece, /Map Piece Collected/);
  assert.doesNotMatch(piece, /Verisium Unlocked/);
  const page = await openPage(t, { clientLog: logText(login(), enter('Kingsmarch'), levelUp('Hero', 50)) });
  await page.evaluate("patchCharProgressAtomic('hero', { manualToggle: { rewardId: 'pickup_dannig_hand_in', checked: true } })");
  await page.receive('overlay:zone-changed', { zone: 'Deserted Post' });
  const hud = page.text('zone-widget-body');
  assert.doesNotMatch(hud, /Give all 4 Map Pieces/);
  assert.match(hud, /Complete the Expedition.*return/i);
  await page.receive('overlay:verisium-event', { id: 'v_a4_vault', status: 'visited', characterName: 'Hero' });
  await page.receive('overlay:open-drawer', { tab: 'guide' });
  await page.click('.guide-subtab-btn[data-guide-sub="verisium"]');
  assert.doesNotMatch(page.text('guide-accordion'), /Verisium Unlocked!|5 \/ 5/);
});

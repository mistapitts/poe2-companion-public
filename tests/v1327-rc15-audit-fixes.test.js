'use strict';

// The findings of the two RC14 audits. Everything runs against the real main process, hub and page with an
// isolated data folder; see helpers/main-app.js and helpers/renderer-page.js for what is replaced.
// Inbox folders, Trade, prices and budgets (Sol P2-06, 07, 11, 12, 13) are tested in v1327-rc15-hub.test.js,
// Chaos Inoculation advice, coach memory, the Knowledge Base and the logs (Sol P2-05) in v1327-rc15-coach-text.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const isolated = require('./helpers/isolated-env');

const { makeLegalAcceptance } = require('../overlay/legal-consent');
const { adoptOldSourceData } = require('../overlay/old-source-data');
const { waitForScreenSnip } = require('../overlay/screen-snip');
const { getVerisiumScopeKey, readVerisiumScope, scanClientLogForVerisium } = require('../overlay/verisium-tracker');
const { WindowsInputBridge } = require('../overlay/win-input');
const { checkElectronUsage } = require('./helpers/electron-api');
const { createFakeClipboard, createFakeHelper, jpegDataUrlOf, makePng, startMainApp } = require('./helpers/main-app');
const { F_MODULES, F_ROOT, F_SEVEN_ZIP, fBuildRelease, fNoSevenZip, fPackAsar, fVerify } = require('./helpers/release-fixture');
const {
  POB_READY, WITH_AI, enter, httpStatus, levelUp, logLine, logText, login, openHero, openPage, pobCode, pobXml, savedBuild,
} = require('./helpers/renderer-page');

const imported = (app) => app.sentTo('overlay:pob-imported').map(({ build }) => [build.characterName, build.level]);
const savedLevel = async (app, name) => (await app.invoke('pob:load-build', name)).build.level;

// ------------------------------------------------------------------------------------------------------------
// Guided import
// ------------------------------------------------------------------------------------------------------------
test('RC15 Sol P1-01 a code that was copied before a guided import is never imported by itself, even when the clipboard could not be read at first', async (t) => {
  for (const sequence of ['works', 'refused']) {
    const app = await startMainApp(t, { files: { 'builds/Hero.json': savedBuild('Hero', { level: 92 }) } });
    if (sequence === 'refused') app.helper.replies.CLIP_SEQ = '0';
    app.clipboard.setText(pobCode({ name: 'Hero', level: 70 }));
    app.clipboard.state.busy = true;
    assert.equal((await app.pobBridge.startGuideSession('Hero')).ok, true);
    await app.sleep(800);
    app.clipboard.state.busy = false;
    await app.sleep(1600);
    assert.deepEqual([imported(app), await savedLevel(app, 'Hero')], [[], 92], `RC14 put the old level 70 copy over the build (sequence ${sequence})`);

    app.clipboard.setText(pobCode({ name: 'Hero', level: 93 }));
    await app.waitFor(() => imported(app).length > 0, 'the copied build');
    assert.deepEqual([imported(app), await savedLevel(app, 'Hero')], [[['Hero', 93]], 93], 'A copy made now still counts');
    app.pobBridge.stopGuideSession();
  }
});

test('RC15 a chat command during a guided import puts the old clipboard text back, which is no new copy', async (t) => {
  const app = await startMainApp(t, { files: { 'builds/Hero.json': savedBuild('Hero', { level: 92 }) } });
  const old = pobCode({ name: 'Hero', level: 70 });
  app.clipboard.setText(old);
  await app.pobBridge.startGuideSession('Hero');
  app.helper.replies.CHAT = async () => {
    app.clipboard.setText('/hideout');
    await app.sleep(900);
    app.clipboard.setText(old);
    return 'sent';
  };
  await app.winInput.sendChatCommand('/hideout');
  await app.sleep(1000);
  assert.deepEqual([imported(app), await savedLevel(app, 'Hero')], [[], 92]);

  app.clipboard.setText(old); // the player presses Copy in PoB2 themselves
  await app.waitFor(() => /only level 70/.test(app.pobBridge.statusMessage), 'the question about the lower level');
  assert.deepEqual([imported(app), await savedLevel(app, 'Hero')], [[], 92]);
  await app.sleep(1100);
  await app.pobBridge.importFromClipboardNow({ manualTrigger: true });
  assert.deepEqual([imported(app), await savedLevel(app, 'Hero')], [[['Hero', 70]], 70]);
  app.pobBridge.stopGuideSession();
});

test('RC15 Sol P1-01 a clipboard that is put back late, after another program had blocked it, is no new copy either', async (t) => {
  for (const isEarly of [false, true]) {
    const app = await startMainApp(t, { files: { 'builds/Hero.json': savedBuild('Hero', { level: 92 }) } });
    const old = pobCode({ name: 'Hero', level: 70 });
    app.clipboard.setText(old);
    app.helper.replies.CHAT = () => { app.clipboard.setText('/hideout'); return 'sent-clipboard-restore-failed'; };
    // The import starts before the chat command, or while the command is still on the clipboard.
    if (!isEarly) await app.pobBridge.startGuideSession('Hero');
    await app.winInput.sendChatCommand('/hideout');
    if (isEarly) await app.pobBridge.startGuideSession('Hero');
    await app.sleep(900);
    app.clipboard.setText(old); // the helper tries again until it works
    await app.sleep(1100);
    assert.deepEqual([imported(app), await savedLevel(app, 'Hero')], [[], 92], 'RC14 put the old level 70 copy over the build');

    app.clipboard.setText(pobCode({ name: 'Hero', level: 93 }));
    await app.waitFor(() => imported(app).length > 0, 'the copied build');
    assert.deepEqual(imported(app), [['Hero', 93]]);
    app.pobBridge.stopGuideSession();
  }
});

test('RC15 importing by hand while another program holds the clipboard says so', async (t) => {
  const app = await startMainApp(t);
  app.clipboard.setText(pobCode({ name: 'Hero' }));
  await app.pobBridge.startGuideSession('Hero');
  app.clipboard.state.busy = true;
  await app.pobBridge.importFromClipboardNow({ manualTrigger: true });
  assert.match(app.pobBridge.statusMessage, /Another program is using the clipboard right now/);
  app.pobBridge.stopGuideSession();
});

test('RC15 an old PoB2 file that appears late in a guided import is not taken for a new one', async (t) => {
  const app = await startMainApp(t, { files: { 'builds/Hero.json': savedBuild('Hero', { level: 92 }) } });
  await app.pobBridge.startGuideSession('Hero');
  const put = (file, level, time) => {
    const target = path.join(app.pobBuilds, file);
    fs.writeFileSync(target, pobXml({ name: 'Hero', level }));
    fs.utimesSync(target, time, time);
  };
  put('Old.xml', 70, new Date(Date.now() - 86400000)); // e.g. restored by a cloud drive
  await app.sleep(1800);
  assert.deepEqual([imported(app), await savedLevel(app, 'Hero')], [[], 92]);
  put('New.xml', 93, new Date());
  await app.waitFor(() => imported(app).length > 0, 'the saved PoB2 build');
  assert.equal(await savedLevel(app, 'Hero'), 93);
  app.pobBridge.stopGuideSession();
});

// ------------------------------------------------------------------------------------------------------------
// Builds saved by older versions
// ------------------------------------------------------------------------------------------------------------
// As v1.3.26 and RC13 wrote them: parser version 2, no hash of their own, quick edits only recognizable by shape.
function oldBuild(label, xmlOptions, more = {}) {
  const { pobCharacterHash, ...build } = savedBuild(label, xmlOptions);
  return { ...build, parserVersion: 2, rawXml: pobXml(xmlOptions), ...more };
}

test('RC15 Sol P2-02 a build saved with an older parser is read again and keeps what the player added', async (t) => {
  const old = oldBuild('Hero', { name: 'Hero' }, { targetBuildInput: 'https://pobb.in/hero', targetBuildLabel: 'Hero guide', league: 'Standard' });
  old.equipped.Helmet = { ...old.equipped.Helmet, mods: ['a value the old parser read wrong'] };
  old.equipped.Belt = { slot: 'Belt', rarity: 'Rare', name: 'Quick Belt', baseType: 'Quick Belt', itemLevel: 70, quality: 0, mods: ['+90 to maximum Life'], openSlots: 5, runes: [], corrupted: false };
  old.skills = [
    { index: 1, label: 'Comet', slot: '', enabled: true, activeSkill: { name: 'Comet', level: 20, quality: 0, enabled: true, isSupport: false }, supports: [], gems: [{ name: 'Comet', enabled: true }] },
    ...old.skills,
  ];
  const app = await startMainApp(t, { files: { 'builds/Hero.json': old } });
  const { build } = await app.invoke('pob:load-build', 'Hero');
  assert.deepEqual(build.equipped.Helmet.mods, savedBuild('Hero').equipped.Helmet.mods, 'RC14 kept the wrong value');
  assert.equal(build.equipped.Belt.name, 'Quick Belt', 'The quick gear edit is still there');
  const comet = build.skills.find((s) => s.activeSkill?.name === 'Comet');
  assert.ok(comet, 'So is the quick skill edit');
  assert.ok(!Number.isInteger(comet.index), 'It cannot be mistaken for the first skill of the PoB2 build');
  assert.deepEqual([build.targetBuildInput, build.targetBuildLabel, build.league], ['https://pobb.in/hero', 'Hero guide', 'Standard']);

  const again = JSON.parse(fs.readFileSync(path.join(app.userData, 'builds', 'Hero.json'), 'utf8'));
  assert.equal(again.parserVersion, require('../hub/pob-parser').POB_PARSER_VERSION, 'The file is updated once, not at every start');
});

test('RC15 Opus B1 an unnamed character of an older version keeps its guide, goal and chat after an update', async (t) => {
  const label = 'Stormweaver (Lvl 80)';
  const app = await startMainApp(t, {
    files: {
      'builds/Stormweaver_Lvl_80.json': oldBuild(label, { name: 'Hero' }, { targetBuildInput: 'https://pobb.in/guide', targetBuildLabel: 'My guide' }),
      'builds/Stormweaver_Lvl_80.memory.json': {
        characterName: label, coreProfile: { targetContent: 'bossing', plannedGoal: 'Kill Uber Arbiter' }, chatMessages: [{ role: 'user', text: 'Which boots?', at: '2026-12-01T10:00:00.000Z' }],
      },
    },
  });
  const parsed = await app.invoke('pob:parse-code', { code: pobCode({ name: 'Hero', level: 81 }), characterName: '' });
  const { build } = await app.invoke('pob:save-build', parsed.build);
  const memory = await app.invoke('pob:load-memory', build.characterName);
  assert.deepEqual([build.level, build.targetBuildInput, memory.coreProfile.plannedGoal, memory.chatMessages.length], [81, 'https://pobb.in/guide', 'Kill Uber Arbiter', 1], 'RC14 started an empty character');

  // The game log names the character later. Everything moves to the real name.
  await app.gameLogs(login(), enter('Clearfell Encampment'), levelUp('Hero', 82));
  await app.waitFor(() => app.pobBridge.loadSavedBuild('Hero'), 'the build to get its name');
  const named = await app.invoke('pob:load-build', 'Hero');
  assert.equal(named.build.targetBuildInput, 'https://pobb.in/guide');
  assert.equal((await app.invoke('pob:load-memory', 'Hero')).chatMessages.length, 1);
});

test('RC15 Opus P3-2 a build only takes its real name once its memory is there too', async (t) => {
  const label = 'Stormweaver (Lvl 80)';
  const app = await startMainApp(t, {
    files: {
      'builds/Stormweaver_Lvl_80.json': oldBuild(label, { name: 'Hero' }),
      'builds/Stormweaver_Lvl_80.memory.json': { characterName: label, userNotes: 'Notes of the label' },
    },
  });
  const failing = t.mock.method(app.pobBridge, '_writeCharacterMemory', () => { throw new Error('The disk is full'); });
  try { app.pobBridge._claimUnnamedBuild('Hero'); } catch { /* the caller tries again at the next start */ }
  failing.mock.restore();
  assert.notEqual(app.pobBridge.loadCharacterMemory(label).userNotes, '', 'The notes are not lost');
  app.pobBridge._claimUnnamedBuild('Hero');
  assert.equal(app.pobBridge.loadCharacterMemory('Hero').userNotes, 'Notes of the label', 'RC14 had already renamed the build and never looked again');
});

// ------------------------------------------------------------------------------------------------------------
// Whose reward is it?
// ------------------------------------------------------------------------------------------------------------
const PASSIVE_BOOK = logLine(': You have received 2 Weapon Set Passive Skill Points.');
const INSCRIPTION = logLine("Farrow: These inscriptions... I've never laid eyes on them before.");
const BOOK_ID = 'a1_crowbell_sp';
const FRIEND_FIRST = [enter('Hunting Grounds'), levelUp('Friend', 11), PASSIVE_BOOK, INSCRIPTION].flat();

/** Per character: the rewards and rune stones the saved config credits them with. */
const credits = (app) => {
  const { characterProgress = {}, verisiumProgressByScope = {} } = app.readConfig();
  const found = {};
  for (const [name, entry] of Object.entries(characterProgress)) if (entry.checkedRewards?.length) found[name] = [...entry.checkedRewards];
  for (const [scope, records] of Object.entries(verisiumProgressByScope)) {
    const name = scope.split('|').pop().toLowerCase();
    if (Object.keys(records).length) found[name] = [...(found[name] || []), ...Object.keys(records)];
  }
  return found;
};
const openParty = (t, options = {}) => openPage(t, { answers: POB_READY, files: Object.fromEntries((options.builds ?? [savedBuild('Hero')]).map((build) => [`builds/${build.characterName}.json`, build])), config: { pobLabAutoMode: 'manual', ...options.config }, clientLog: options.clientLog ?? logText(login()) });

test('RC15 Sol P2-01 what a friend was credited with by mistake moves to the player, and never stays with both', async (t) => {
  const party = await openParty(t);
  for (const line of FRIEND_FIRST) { await party.app.gameLogs(line); await party.idle(); }
  const mistaken = credits(party.app);
  assert.ok(mistaken.friend?.includes(BOOK_ID) && mistaken.friend.length > 1, 'Until now the friend looks like the player');
  await party.app.gameLogs(levelUp('Hero', 13));
  await party.idle();
  const corrected = credits(party.app);
  assert.deepEqual(Object.keys(corrected), ['hero'], 'RC14 kept the rewards for Friend too');
  assert.deepEqual(corrected.hero.sort(), mistaken.friend.sort(), 'Nothing is lost');

  // All of it can also arrive in one piece.
  const atOnce = await openParty(t);
  await atOnce.app.gameLogs(FRIEND_FIRST, levelUp('Hero', 13));
  await atOnce.idle();
  assert.deepEqual(credits(atOnce.app), corrected);
});

test('RC15 Sol P2-01 the correction also works after a restart, and leaves alone what the friend had before', async (t) => {
  const before = {
    characterProgress: { friend: { visitedZones: ['Clearfell'], checkedRewards: ['a1_una_lute_sp'], uncheckedRewards: [], rewardSources: { a1_una_lute_sp: 'clientlog' }, manualStepOrder: null } },
  };
  const first = await openParty(t, { config: before });
  await first.app.gameLogs(FRIEND_FIRST);
  await first.idle();
  assert.ok(credits(first.app).friend.includes(BOOK_ID));
  const { clientLogPath, pobCustomDir, ...config } = first.app.readConfig(); // the next start has its own folders

  const second = await openParty(t, { config, clientLog: logText(login(), FRIEND_FIRST) });
  await second.app.gameLogs(levelUp('Hero', 13));
  await second.idle();
  assert.deepEqual(credits(second.app).friend, ['a1_una_lute_sp']);
  assert.deepEqual(second.app.readConfig().characterProgress.friend.visitedZones, ['Clearfell']);
  assert.deepEqual([...credits(second.app).friend, ...credits(second.app).hero].sort(), credits(first.app).friend.sort(), 'The player gets the rest');
  assert.deepEqual(second.app.readConfig().characterProgress.hero.visitedZones, ['Hunting Grounds']);

  // The friend can also be ruled out in one run, and the player named only in the next.
  const third = await openParty(t, { builds: [] });
  await play(third, FRIEND_FIRST, joined('Friend'));
  assert.deepEqual(credits(third.app), {}, 'Nobody is known to have earned it yet');
  const fourth = await openParty(t, { builds: [], config: nextStart(third.app.readConfig()), clientLog: logText(login(), FRIEND_FIRST, joined('Friend')) });
  await play(fourth, levelUp('Hero', 13));
  assert.deepEqual(credits(fourth.app).hero.sort(), credits(first.app).friend.filter((id) => id !== 'a1_una_lute_sp').sort());
});

test('RC15 Sol P2-01 a credit for another player that arrives after the correction is dropped, a tick by hand is not', async (t) => {
  const { app, idle } = await openParty(t);
  await app.gameLogs(FRIEND_FIRST, levelUp('Hero', 13));
  await idle();
  const patch = (more) => app.invoke('char-progress:patch', { charKey: 'friend', patch: more });
  await patch({ autoAddRewards: [BOOK_ID], autoAddSource: 'clientlog', addVisitedZones: ['Hunting Grounds'] });
  assert.equal(credits(app).friend, undefined);
  await patch({ manualToggle: { rewardId: BOOK_ID, checked: true } });
  assert.deepEqual(credits(app).friend, [BOOK_ID]);
});

const onDay = (day, ...lines) => lines.flat().map((line) => line.replace('2026/12/22', `2026/12/${day}`));
const joined = (name) => logLine(`: ${name} has joined the area.`);
const progressOf = (app, name) => {
  const { visitedZones = [], questProgressOrder } = app.readConfig().characterProgress?.[name] || {};
  return { credits: (credits(app)[name] || []).sort(), zones: visitedZones, step: questProgressOrder };
};
const nextStart = ({ clientLogPath, pobCustomDir, ...config }) => config; // each start has its own folders
async function play({ app, idle }, ...lines) {
  for (const line of lines.flat()) { await app.gameLogs(line); await idle(); }
}

test('RC15 Sol P2-01 a friend who is taken for the player for a moment costs the player nothing', async (t) => {
  const dayOne = await openParty(t, { builds: [], clientLog: logText(onDay(20, login())) });
  await play(dayOne, onDay(20, enter('Clearfell'), levelUp('Hero', 5), enter('The Grelwood'), enter('Hunting Grounds'), PASSIVE_BOOK, INSCRIPTION, enter('Freythorn')));
  const earned = progressOf(dayOne.app, 'hero');
  assert.ok(earned.credits.length > 1 && earned.zones.length > 3 && earned.step > 0);

  // The game was started before the app. Only the friend has a saved build here, so the app believes in the friend.
  const dayTwo = await openParty(t, { config: nextStart(dayOne.app.readConfig()), builds: [savedBuild('Friend')], clientLog: logText(onDay(22, login(), enter('Freythorn'), levelUp('Hero', 9))) });
  await play(dayTwo, onDay(22, levelUp('Friend', 41)));
  assert.equal(dayTwo.app.readConfig().autoCharacter.name, 'Friend');
  assert.deepEqual(progressOf(dayTwo.app, 'hero'), earned, 'What was earned in an earlier login is not in question');
  await play(dayTwo, onDay(22, joined('Friend')));
  assert.equal(dayTwo.app.readConfig().autoCharacter.name, 'Hero');
  assert.deepEqual(progressOf(dayTwo.app, 'hero'), earned);
  assert.deepEqual(progressOf(dayTwo.app, 'friend').credits, []);
});

test('RC15 Sol P2-01 what was taken from the player in this login comes back with the name, also after a restart', async (t) => {
  // Yesterday ended with the friend on screen, so the friend counts as the last known character.
  const first = await openParty(t, { builds: [], config: { autoCharacter: { name: 'Friend', className: 'Witch', level: 40 } } });
  const played = [login(), enter('Clearfell'), levelUp('Hero', 5), enter('The Grelwood'), enter('Hunting Grounds'), PASSIVE_BOOK, INSCRIPTION, enter('Freythorn')];
  await play(first, played);
  const earned = progressOf(first.app, 'hero');
  await play(first, levelUp('Friend', 41));
  assert.deepEqual(progressOf(first.app, 'hero').credits, []);
  await first.app.invoke('char-progress:patch', { charKey: 'hero', patch: { manualToggle: { rewardId: 'a1_una_lute_sp', checked: true } } });

  const second = await openParty(t, { builds: [], config: nextStart(first.app.readConfig()), clientLog: logText(played, levelUp('Friend', 41)) });
  await play(second, joined('Friend'));
  const again = progressOf(second.app, 'hero');
  assert.deepEqual([again.credits, again.zones, again.step], [[...earned.credits, 'a1_una_lute_sp'].sort(), earned.zones, earned.step]);
  assert.deepEqual(progressOf(second.app, 'friend').credits, []);
  // And it can still be taken back if that was the mistake after all.
  assert.equal(second.app.readConfig().creditsBefore.name, 'hero');
});

test('RC15 Sol P2-01 a login right after the correction does not leave the reward with both', async (t) => {
  const together = await openParty(t);
  await play(together, FRIEND_FIRST);
  await together.app.gameLogs(levelUp('Hero', 13), login()); // read in one go
  await together.idle();
  assert.deepEqual(Object.keys(credits(together.app)), ['hero'], 'RC14 left the reward with Friend too');
  assert.notEqual(together.app.readConfig().autoCharacter?.name, 'Friend');

  const first = await openParty(t);
  await play(first, FRIEND_FIRST);
  const second = await openParty(t, { config: nextStart(first.app.readConfig()), clientLog: logText(login(), FRIEND_FIRST, levelUp('Hero', 13), login()) });
  await second.idle();
  assert.equal(credits(second.app).friend, undefined, 'Both lines were written while the app was closed');

  // In another login the same name may be the player's own character.
  const own = await openParty(t, { builds: [] });
  await play(own, onDay(20, login(), levelUp('Friend', 11), levelUp('Hero', 13)), onDay(21, login(), FRIEND_FIRST));
  const kept = await openParty(t, { builds: [], config: nextStart(own.app.readConfig()), clientLog: logText(onDay(20, login(), levelUp('Friend', 11), levelUp('Hero', 13)), onDay(21, login(), FRIEND_FIRST)) });
  await kept.idle();
  assert.ok(credits(own.app).friend.includes(BOOK_ID));
  assert.deepEqual(credits(kept.app), credits(own.app));
});

test('RC15 Sol P2-01 a mix-up that nobody cleared up before the login ended still costs the player nothing', async (t) => {
  const played = onDay(20, login(), enter('Clearfell'), levelUp('Hero', 5), enter('Hunting Grounds'), PASSIVE_BOOK, INSCRIPTION);
  const mixUp = async () => {
    // Yesterday ended with the friend on screen, so the friend counts as the last known character.
    const party = await openParty(t, { builds: [], config: { autoCharacter: { name: 'Friend', className: 'Witch', level: 40 } } });
    await play(party, played);
    const earned = progressOf(party.app, 'hero');
    assert.ok(earned.credits.length > 1);
    await play(party, onDay(20, levelUp('Friend', 41)));
    assert.deepEqual(progressOf(party.app, 'hero').credits, []);
    return { party, earned };
  };

  const { party, earned } = await mixUp();
  await play(party, onDay(21, login(), levelUp('Hero', 6)));
  assert.deepEqual(progressOf(party.app, 'hero'), earned, 'The next login names the player again');

  // The log has grown so much since that the app cannot see the login any more.
  const { party: closed } = await mixUp();
  const config = nextStart(closed.app.readConfig());
  const reopened = await openParty(t, { builds: [], config, clientLog: logText(onDay(21, enter('Hunting Grounds'))) });
  await play(reopened, onDay(21, joined('Friend'), levelUp('Hero', 6)));
  assert.deepEqual(progressOf(reopened.app, 'hero'), earned);

  // Whoever joined the area is certainly somebody else, so nothing is kept for that name.
  await play(reopened, onDay(22, login(), levelUp('Hero', 7)));
  assert.deepEqual(reopened.app.readConfig().creditsTaken, {});
});

test('RC15 Sol P2-01 the player gets everything back even without another level-up, once the friend is seen as somebody else', async (t) => {
  const party = await openParty(t, { builds: [], config: { autoCharacter: { name: 'Friend', className: 'Witch', level: 40 } } });
  await play(party, onDay(20, login(), enter('Clearfell'), levelUp('Hero', 100), enter('Hunting Grounds'), PASSIVE_BOOK, INSCRIPTION));
  const earned = progressOf(party.app, 'hero');
  assert.ok(earned.credits.length > 1);
  await play(party, onDay(20, levelUp('Friend', 41)), onDay(21, login(), joined('Friend')), onDay(22, login()));
  assert.deepEqual(progressOf(party.app, 'hero'), earned);
});

test('RC15 Sol P2-01 a character can be called Constructor', async (t) => {
  const party = await openParty(t, { builds: [savedBuild('Constructor')] });
  await play(party, FRIEND_FIRST, levelUp('Constructor', 13));
  const earned = credits(party.app);
  assert.deepEqual([Object.keys(earned), earned.constructor.length > 1], [['constructor'], true]);
  const config = nextStart(party.app.readConfig());
  // At the start the log can also name nobody but a stranger of that name.
  for (const [builds, log] of [[['Constructor'], [FRIEND_FIRST, levelUp('Constructor', 13)]], [['Hero'], [levelUp('Constructor', 13)]]]) {
    const next = await openParty(t, { builds: builds.map((name) => savedBuild(name)), config, clientLog: logText(login(), ...log) });
    await next.idle();
    assert.deepEqual(credits(next.app), earned);
  }
});

test('RC15 Sol P2-01 what comes back from an earlier login is not moved on to the character of this one', async (t) => {
  const party = await openParty(t, { builds: [savedBuild('Hero'), savedBuild('Alt')] });
  await play(party, onDay(20, login(), FRIEND_FIRST, levelUp('Hero', 13)));
  const { credits: earned } = progressOf(party.app, 'hero');
  assert.ok(earned.length > 1);
  await play(party, onDay(21, login(), levelUp('Friend', 12), enter('Freythorn'), levelUp('Alt', 30)));
  assert.deepEqual(credits(party.app), { hero: party.app.readConfig().characterProgress.hero.checkedRewards.concat(earned.filter((id) => id !== BOOK_ID)) });
  assert.deepEqual(progressOf(party.app, 'alt').zones, ['Freythorn'], 'Only what was earned in this login');
});

test('RC15 Sol P2-01 the correction and the end of the login can both have been written while the app was closed', async (t) => {
  const first = await openParty(t);
  await play(first, FRIEND_FIRST);
  const earned = progressOf(first.app, 'friend').credits;
  const log = logText(login(), FRIEND_FIRST, levelUp('Hero', 13), login());
  const second = await openParty(t, { config: nextStart(first.app.readConfig()), clientLog: log });
  await second.idle();
  assert.deepEqual([progressOf(second.app, 'friend').credits, progressOf(second.app, 'hero').credits], [[], earned]);
});

test('RC15 Sol P2-01 rune stones that an older version saved for a name with other letters stay', async (t) => {
  const find = (source) => ({ status: source === 'user' ? 'manual' : 'auto', source });
  const older = { v_a2_keth: find('clientlog'), v_a2_deshar: find('user') };
  const verisiumProgressByScope = { 'conquerors_of_wraeclast|zo_': older };
  const shown = (app) => Object.keys(readVerisiumScope(app.readConfig(), getVerisiumScopeKey('Conquerors of Wraeclast', 'Zo\u00eb'))).sort();

  const party = await openParty(t, { builds: [savedBuild('Zo\u00eb')], config: { verisiumProgressByScope } });
  await play(party, FRIEND_FIRST, levelUp('Zo\u00eb', 13));
  assert.deepEqual(shown(party.app), ['v_a1_hunting_grounds', ...Object.keys(older)].sort(), 'What the friend was credited with comes on top');

  const other = await openParty(t, { builds: [], config: { verisiumProgressByScope } });
  await play(other, enter('Hunting Grounds'), levelUp('Zo\u00eb', 13), INSCRIPTION, levelUp('Friend', 11), joined('Zo\u00eb'));
  assert.deepEqual(shown(other.app), Object.keys(older).sort(), 'Only what this login added is taken back');
});

test('RC15 Sol P2-01 the scan of the whole log credits each find to one character', async () => {
  const logPath = path.join(fs.mkdtempSync(path.join(isolated.root, 'history-')), 'Client.txt');
  const scan = async (options, ...lines) => {
    fs.writeFileSync(logPath, logText(login(), ...lines));
    const { detected } = await scanClientLogForVerisium(logPath, options);
    return [...new Set(Object.values(detected).map((find) => find.character))];
  };
  const friendLeaves = logLine(': Friend has left the area.');
  assert.deepEqual(await scan({}, FRIEND_FIRST, friendLeaves, levelUp('Hero', 13)), ['Hero']);
  assert.deepEqual(await scan({ characterName: 'Hero' }, FRIEND_FIRST, levelUp('Hero', 13)), ['Hero']);
  assert.deepEqual(await scan({ characterName: 'Friend' }, FRIEND_FIRST, friendLeaves, levelUp('Hero', 13)), [], 'RC14 gave it to both');
});

// ------------------------------------------------------------------------------------------------------------
// Screen snips, the Windows helper and the Trade window
// ------------------------------------------------------------------------------------------------------------
test('RC15 Sol P2-03 after a cancelled snip, a picture that could not be read beforehand is never taken for it', async (t) => {
  const old = makePng(30, 30, 9);
  const snip = makePng(40, 20, 5);
  const app = await startMainApp(t);
  app.helper.replies.CLIP_SEQ = 'unknown';
  app.clipboard.setPicture(old);
  app.clipboard.state.busy = true;
  // The player closes the picker without selecting anything, and only then the clipboard is free again.
  app.onOpenExternal = () => {
    app.helper.replies.IS_SNIP_ACTIVE = '1';
    setTimeout(() => { app.helper.replies.IS_SNIP_ACTIVE = '0'; app.clipboard.state.busy = false; }, 500);
  };
  const cancelled = await app.invoke('overlay:capture-screen-snip');
  assert.deepEqual([cancelled.ok, cancelled.dataUrl], [false, undefined], 'RC14 returned the old picture');

  app.onOpenExternal = () => {
    app.helper.replies.IS_SNIP_ACTIVE = '1';
    setTimeout(() => { app.clipboard.setPicture(snip); app.helper.replies.IS_SNIP_ACTIVE = '0'; }, 500);
  };
  assert.deepEqual(await app.invoke('overlay:capture-screen-snip'), { ok: true, dataUrl: jpegDataUrlOf(snip) }, 'A real snip still works');
});

test('RC15 Sol P2-03 whatever the clipboard tells about itself, only a picture that is certainly new is the snip', async () => {
  /** One snip in virtual time, with a clipboard that another program holds until `freeAt`. The picker closes after 3 seconds. */
  const play = async ({ sequence, freeAt, snipAt = Infinity }) => {
    let now = 0;
    const isCopied = () => now >= snipAt;
    const { status, image } = await waitForScreenSnip({
      openPicker: async () => {},
      isPickerOpen: async () => now >= 400 && now < 3000,
      isBackInFront: async () => now >= 3000,
      getClipboardState: async () => ({ sequence: sequence ? 5 + isCopied() : null, ownWrite: false, recoveryPending: false }),
      readClipboardImage: async () => {
        if (now < freeAt) throw new Error('busy');
        return isCopied() ? { image: 'snip', sha256: 'b' } : { image: 'old', sha256: 'a' };
      },
      now: () => now,
      sleep: async (ms) => { now += ms; },
    });
    return image || status;
  };
  for (const sequence of [true, false]) {
    const cancelled = [await play({ sequence, freeAt: 2000 }), await play({ sequence, freeAt: 3300 })];
    assert.ok(cancelled.every((result) => ['cancelled', 'unconfirmed'].includes(result)), `${cancelled} (${sequence ? 'with' : 'without'} a sequence number)`);
    assert.equal(await play({ sequence, freeAt: 0, snipAt: 2950 }), 'snip');
    assert.equal(await play({ sequence, freeAt: 1000, snipAt: 2950 }), 'snip', 'The old picture could be read before the player was done');
  }
  assert.equal(await play({ sequence: true, freeAt: 3300, snipAt: 2950 }), 'snip', 'The sequence number tells that something was copied since');
  assert.equal(await play({ sequence: false, freeAt: 3300, snipAt: 2950 }), 'unconfirmed', 'Here nobody can know');
});

test('RC15 the clipboard warning comes even when the helper stops while the next chat command is only being checked', async (t) => {
  const app = await startMainApp(t);
  const warnings = () => app.sentTo('overlay:toast').filter(({ title }) => title === 'Check Your Clipboard').length;
  app.helper.replies.CHAT = 'sent-clipboard-restore-failed';
  assert.equal((await app.winInput.sendChatCommand('/hideout')).clipboardRestoreFailed, true);
  app.helper.replies.POE_FOREGROUND_ID = () => { app.helper.proc.exit(1); };
  assert.deepEqual(await app.winInput.sendChatCommand('/kingsmarch'), { ok: false, value: 'not-focused' });
  assert.equal(warnings(), 1, 'This command never touched the clipboard, so nobody else reports it');
});

test('RC15 without the native helper, a window is not brought to the front by a command that waited too long', { skip: process.platform !== 'win32' }, async (t) => {
  const bridge = new WindowsInputBridge({ resolveNativeHelperPathImpl: () => null });
  bridge.start();
  t.after(() => bridge.stopGracefully());
  // Only expired commands: the script must answer before it looks at any window.
  for (const command of ['FOCUS_POE', 'FOCUS_POB']) {
    assert.deepEqual(await bridge._send(command, String(Date.now() - 100), 30000), { ok: true, value: 'stale' });
  }

  const helper = createFakeHelper(createFakeClipboard());
  const sender = new WindowsInputBridge({ spawnImpl: helper.spawn, resolveNativeHelperPathImpl: () => null });
  sender.start();
  await sender.focusPoe2();
  const [{ arg }] = helper.sent('FOCUS_POE');
  assert.ok(Number(arg) > Date.now() && Number(arg) <= Date.now() + 600, 'The script is told until when the command counts');
});

test('RC15 a Trade page that does not load is reported instead of leaving an empty window', async (t) => {
  const page = await openPage(t, { config: { tradeBrowser: 'in-overlay' } });
  const { app } = page;
  const url = 'https://www.pathofexile.com/trade2/search/poe2/Standard/abc';
  const open = async () => { page.evaluate(`openOfficialPriceTradeUrl('${url}')`); await page.idle(); };
  const tradeWindow = () => app.windows.at(-1);

  await open();
  assert.equal(tradeWindow().isDestroyed(), false);
  assert.deepEqual(page.toasts, []);

  // Another page replacing this one is no failure.
  app.pageError = Object.assign(new Error('ERR_ABORTED (-3)'), { code: 'ERR_ABORTED' });
  app.pageInstead = 'https://www.pathofexile.com/login';
  await open();
  assert.deepEqual([tradeWindow().isDestroyed(), page.toasts], [false, []]);

  app.pageInstead = '';
  app.pageError = Object.assign(new Error('ERR_INTERNET_DISCONNECTED (-106)'), { code: 'ERR_INTERNET_DISCONNECTED' });
  await open();
  assert.equal(tradeWindow().isDestroyed(), true);
  assert.equal(page.toasts.length, 1);
  assert.match(page.toasts[0].join(' '), /Trade Did Not Open.*could not be loaded \(ERR_INTERNET_DISCONNECTED\)/);
  assert.equal((await app.invoke('overlay:open-trade-url', url)).ok, false, 'The same for a new window');
});

test('RC15 the Electron API check also finds a dropped Promise of a window', () => {
  assert.deepEqual(checkElectronUsage('win.loadURL(url);\nawait win.loadURL(url);\nwin.loadFile(file).catch(log);\nwin.show();'), ['line 1: BrowserWindow.loadURL() returns a Promise that is not awaited']);
});

// ------------------------------------------------------------------------------------------------------------
// Build Coach calculates what was asked, or says that it did not
// ------------------------------------------------------------------------------------------------------------
const RESULT = { ok: true, dpsDeltaPct: 5, ehpDeltaPct: 0, perSkill: [], warnings: [] };
const gemOff = (skillGroupIndex) => ({ action: 'toggle', skillGroupIndex, enabled: false });
const HELMET_TEXT = 'Rarity: RARE\nNew Crown\nIron Crown\n--------\n+90 to maximum Life';
/** A Shopper plan in which the listing "helm1" is offered for the Helmet slot. */
const PLAN_WITH_LISTING = {
  ok: true,
  plan: {
    summary: 'Life first',
    recommendedOption: 'B',
    shoppingOptions: { B: { title: 'Life helmet', items: [{ slot: 'Helmet', name: 'New Crown', liveListings: [{ id: 'helm1', price: '5 exalted', rawItemText: HELMET_TEXT }] }] } },
  },
};
/** Asks Build Coach in its tab. Returns the calculations that reached Path of Building 2. */
async function askCoach(page, question = 'What should I change?') {
  const commands = [];
  const answer = page.app.pob.answer || (() => RESULT);
  page.app.pob.answer = (command) => { commands.push(command); return answer(command); };
  await page.click('.build-subtab-btn[data-bsub="coach"]');
  await page.type('build-ask-input', question);
  await page.click('build-ask-send-btn');
  page.app.pob.answer = answer;
  return commands;
}

test('RC15 Sol P2-04 nine gem changes are not cut down to eight without a word', async (t) => {
  const nine = Array.from({ length: 9 }, (_, i) => gemOff(i + 1));
  const answers = { 'POST /api/build/chat': { ok: true, edition: 'public', answer: 'Switch them all off.', simRequests: [{ kind: 'whatif', gemChanges: nine, label: 'All off' }] } };
  const page = await openHero(t, { answers });
  assert.deepEqual(await askCoach(page), [], 'RC14 calculated eight of them');
  assert.match(page.text('build-coach-thread'), /Not verified in Path of Building 2: All off: One calculation takes at most 8 gem changes\..*⚠ Local PoB2 checks failed/);
});

test('RC15 Sol P2-04 a Shopper listing in a calculation is the item itself, and a missing one stops the calculation', async (t) => {
  const page = await openHero(t, { subTab: 'shopper', answers: { 'POST /api/build/advise': PLAN_WITH_LISTING } });
  await page.click('build-generate-btn');
  const ask = (simRequest) => {
    page.answer('POST /api/build/chat', { ok: true, edition: 'public', answer: 'Buy it.', simRequests: [{ label: 'Helmet check', ...simRequest }] });
    return askCoach(page);
  };
  const [whatIf] = await ask({ kind: 'whatif', items: [{ listingId: 'helm1' }], gemChanges: [gemOff(2)] });
  assert.deepEqual([whatIf.cmd, whatIf.items.map(({ slot, itemText }) => [slot, itemText.includes('New Crown')])], ['SIMULATE_WHATIF', [['Helmet', true]]], 'RC14 left the item out');
  const [both] = await ask({ kind: 'whatif', items: [{ slot: 'Boots', itemText: 'Rarity: RARE\nFast Feet\nIron Boots' }], listingId: 'helm1' });
  assert.deepEqual(both.items.map(({ slot }) => slot), ['Boots', 'Helmet'], 'A list and a single item count together');

  for (const kind of ['whatif', 'bundle']) {
    assert.deepEqual(await ask({ kind, items: [{ listingId: 'helm1' }, { listingId: 'gone9' }] }), [], kind);
    assert.match(page.text('build-coach-thread'), /Helmet check: A Shopper listing it asks about is not on this PC any more/);
  }
});

test('RC15 Sol P2-04 checks beyond the limit of one pass are named, not dropped', async (t) => {
  const simRequests = Array.from({ length: 7 }, (_, i) => ({ kind: 'whatif', gemChanges: [gemOff(i + 1)], label: `Check ${i + 1}` }));
  const page = await openHero(t, { settings: WITH_AI, ai: [{ answer: '', simRequests }, { answer: 'Switch group 1 off.' }] });
  assert.equal((await askCoach(page)).length, 6);
  assert.match(page.prompts[1], /Check 7[\s\S]{0,200}Not calculated: one pass runs at most 6 checks/, 'The AI knows it too');
  assert.match(page.text('build-coach-thread'), /6\/7 calculations/);
});

test('RC15 Sol P2-04 a change that Path of Building 2 could not apply is named next to the numbers', async (t) => {
  const page = await openHero(t, { settings: WITH_AI, ai: [{ answer: '', simRequests: [{ kind: 'whatif', gemChanges: [gemOff(2)], addNodeNames: ['Heart of Ice'], label: 'Two changes' }] }, { answer: 'Do both.' }] });
  page.app.pob.answer = () => ({ ...RESULT, unapplied: ['passive "Heart of Ice" (not found)'] });
  await askCoach(page);
  assert.match(page.prompts[1], /Not included in these numbers: passive \\?"Heart of Ice\\?" \(not found\)/);
  assert.match(page.text('build-coach-thread'), /Not included in these numbers: passive "Heart of Ice"/);
});

// ------------------------------------------------------------------------------------------------------------
// Replies of the player's own agent, and answers to the Build Coach's questions
// ------------------------------------------------------------------------------------------------------------
const agentMode = () => ({ aiMode: 'agent-inbox', checkLocalKbFirst: false, agentInboxDir: fs.mkdtempSync(path.join(isolated.root, 'agent-')) });
const askChat = (...active) => new Map([['poe2_public_ask_chat_v1', JSON.stringify({ active, archived: [] })]]);
const savedAskChat = (page) => { const { active, archived } = JSON.parse(page.storage.get('poe2_public_ask_chat_v1')); return [...active, ...archived].filter((m) => m.role === 'assistant'); };
/** A question the player's agent has answered while the app was closed. */
function answered(agentInbox, answer, question = {}) {
  const { id } = agentInbox.createQuestion({ feature: 'askAi', question: 'Who drops Headhunter?', ...question });
  agentInbox.recordAnswer(id, { answer, agentName: 'Codex' });
  return id;
}
const asAlt = [login(), enter('Clearfell Encampment'), levelUp('Alt', 11)];
const COACH_ASKS = { ok: true, edition: 'public', answer: 'That depends.', clarifyingQuestions: [{ question: 'Maps or bosses?', quickReplies: ['Maps', 'Bosses'] }], simRequests: [] };

test('RC15 Sol P2-08 a new reply with the words of an earlier answer is still shown and saved', async (t) => {
  const earlier = { role: 'assistant', badge: 'openrouter', text: 'Any high level boss.', ts: new Date().toISOString() };
  let id;
  const page = await openPage(t, { settings: agentMode(), storage: askChat(earlier), beforeOpen: ({ agentInbox }) => { id = answered(agentInbox, 'Any high level boss.'); } });
  assert.deepEqual(savedAskChat(page).map((m) => [m.text, m.sourceQuestionId]), [['Any high level boss.', undefined], ['Any high level boss.', id]], 'RC14 only noted the reply as delivered');
  await page.receive('overlay:open-drawer', { tab: 'ask' });
  assert.equal(page.text('ask-chat-thread').match(/Any high level boss\./g).length, 2);
});

test('RC15 Sol P2-08 a reply that v1.3.26 has already shown is recognized once and for its own question only', async (t) => {
  let id;
  const storage = askChat();
  const page = await openPage(t, {
    settings: agentMode(),
    storage,
    beforeOpen: ({ agentInbox }) => {
      id = answered(agentInbox, 'Any high level boss.');
      const shown = { role: 'assistant', badge: '🤖 Codex', meta: id, text: 'Any high level boss.', ts: new Date(Date.now() + 50).toISOString() };
      storage.set('poe2_public_ask_chat_v1', JSON.stringify({ active: [shown], archived: [] }));
      answered(agentInbox, 'Any high level boss.', { question: 'Who drops Mageblood?' });
    },
  });
  const [first, second] = savedAskChat(page);
  assert.equal(first.sourceQuestionId, id);
  assert.ok(second.sourceQuestionId && second.sourceQuestionId !== id);
  assert.equal(savedAskChat(page).length, 2);
});

test('RC15 Sol P2-09 a quick reply in Ask AI only goes out for the character and build it was asked about', async (t) => {
  const page = await openHero(t, { builds: [savedBuild('Alt', { helmet: 'Alt Crown' }), savedBuild('Hero')], answers: { 'POST /api/build/chat': COACH_ASKS } });
  const asked = () => page.sent('POST /api/build/chat').map(({ build, question }) => [build.characterName, question]);
  await page.click('.tab-btn[data-tab="ask"]');
  await page.type('ask-input', 'What should I upgrade next?');
  await page.click('ask-send-btn');
  await page.click('.ask-coach-qr-btn');
  assert.deepEqual(asked(), [['Hero', 'What should I upgrade next?'], ['Hero', 'Maps']]);

  await page.app.gameLogs(...asAlt);
  await page.idle();
  await page.click('.ask-coach-qr-btn');
  assert.equal(asked().length, 2, 'RC14 sent the answer about Hero for Alt');
  assert.match(page.text('ask-status'), /Build Coach asked this about Hero\. Open that character to answer it\./);

  // Hero is back, with a newer build than the one the question was about.
  await page.app.gameLogs(login(), enter('Clearfell Encampment'), levelUp('Hero', 81));
  await page.idle();
  await page.app.pobBridge.startGuideSession('Hero');
  assert.equal(await page.app.pobBridge._handleCapturedXml(pobXml({ name: 'Hero', helmet: 'New Crown', level: 81 })), true);
  page.app.pobBridge.stopGuideSession();
  await page.idle();
  await page.click('.ask-coach-qr-btn');
  assert.equal(asked().length, 2);
  assert.match(page.text('ask-status'), /Your build was updated after Build Coach asked this/);
});

test('RC15 Sol P2-09 a quick reply in the Build Coach tab does not go out for a newer build either', async (t) => {
  const page = await openHero(t, { subTab: 'coach', answers: { 'POST /api/build/chat': COACH_ASKS } });
  await page.type('build-ask-input', 'What should I upgrade next?');
  await page.click('build-ask-send-btn');
  await page.app.pobBridge.startGuideSession('Hero');
  assert.equal(await page.app.pobBridge._handleCapturedXml(pobXml({ name: 'Hero', helmet: 'New Crown', level: 81 })), true);
  page.app.pobBridge.stopGuideSession();
  await page.idle();
  await page.click('.coach-qr-btn');
  assert.equal(page.sent('POST /api/build/chat').length, 1);
  assert.deepEqual(page.toasts.at(-1), ['Answer Not Sent', 'Your build was updated after Build Coach asked this. If your answer still fits, type it and send it.']);
});

test('RC15 an answer of the Build Coach that cannot be saved stays on screen and is saved with the next change', async (t) => {
  const page = await openHero(t, { subTab: 'coach', answers: { 'POST /api/build/chat': { ok: true, edition: 'public', answer: 'Take Eldritch Battery.', simRequests: [] } } });
  const savedTexts = () => page.app.pobBridge.loadCharacterMemory('Hero').chatMessages.map((m) => m.text);
  page.answer('pob:save-memory', () => { throw new Error('The disk is full.'); });
  await page.type('build-ask-input', 'Which passive next?');
  await page.click('build-ask-send-btn');
  assert.match(page.text('build-coach-thread'), /Which passive next\?.*Take Eldritch Battery\./, 'RC14 said that Build Coach had answered and showed nothing');
  assert.equal(page.toasts.at(-1)[0], 'Answer Not Saved Yet');
  assert.deepEqual(savedTexts(), []);

  page.answer('pob:save-memory', (_body, real) => real());
  await page.type('build-ask-input', 'And after that?');
  await page.click('build-ask-send-btn');
  assert.deepEqual(savedTexts(), ['Which passive next?', 'Take Eldritch Battery.', 'And after that?', 'Take Eldritch Battery.']);
});

test('RC15 an answer that is not saved yet is still there after a look at another character', async (t) => {
  const page = await openHero(t, {
    subTab: 'coach',
    builds: [savedBuild('Hero'), savedBuild('Alt')],
    answers: { 'POST /api/build/chat': { ok: true, edition: 'public', answer: 'Take Eldritch Battery.', simRequests: [] } },
  });
  const savedTexts = (name) => page.app.pobBridge.loadCharacterMemory(name).chatMessages.map((m) => m.text);
  const ask = async (question) => {
    await page.type('build-ask-input', question);
    await page.click('build-ask-send-btn');
  };
  const switchTo = async (name) => {
    await page.app.gameLogs(login(), enter('Clearfell Encampment'), levelUp(name, 82));
    await page.idle();
    await page.click('.build-subtab-btn[data-bsub="coach"]');
  };
  page.answer('pob:save-memory', () => { throw new Error('The disk is full.'); });
  await ask('Which passive next?');
  page.answer('pob:save-memory', (_body, real) => real());
  await switchTo('Alt');
  await ask('And for this one?');
  assert.doesNotMatch(page.text('build-coach-thread'), /Which passive next/);
  await switchTo('Hero');
  assert.match(page.text('build-coach-thread'), /Which passive next\?.*Take Eldritch Battery\./);
  await ask('And after that?');
  const answer = 'Take Eldritch Battery.';
  assert.deepEqual([savedTexts('Hero'), savedTexts('Alt')], [['Which passive next?', answer, 'And after that?', answer], ['And for this one?', answer]]);
});

test('RC15 a chat that is cleared stays cleared, and refused goals do not cost an unsaved answer', async (t) => {
  let extra = {};
  const page = await openHero(t, {
    subTab: 'coach',
    builds: [savedBuild('Hero'), savedBuild('Alt')],
    answers: { 'POST /api/build/chat': () => ({ ok: true, edition: 'public', answer: 'Take Eldritch Battery.', simRequests: [], ...extra }) },
  });
  const saved = () => {
    const { chatMessages, chatArchive } = page.app.pobBridge.loadCharacterMemory('Hero');
    return [chatMessages, chatArchive].map((list) => list.filter(({ role }) => role === 'user').map(({ text }) => text));
  };
  const ask = async (question) => {
    await page.type('build-ask-input', question);
    await page.click('build-ask-send-btn');
  };
  const askUnsaved = async (question) => {
    page.answer('pob:save-memory', () => { throw new Error('The disk is full.'); });
    await ask(question);
    page.answer('pob:save-memory', (_body, real) => real());
  };
  const switchTo = async (name) => {
    await page.app.gameLogs(login(), enter('Clearfell Encampment'), levelUp(name, 82));
    await page.idle();
    await page.click('.build-subtab-btn[data-bsub="coach"]');
  };

  // The coach proposes the goal that is saved already, so nothing is written with it.
  extra = { coreProfilePatch: { targetContent: 'bossing' } };
  await ask('Which boss?');
  await askUnsaved('Which passive?');
  await ask('Which gem?');
  assert.deepEqual(saved(), [['Which boss?', 'Which passive?', 'Which gem?'], []]);

  // The chat is cleared while another character is loaded.
  extra = {};
  await askUnsaved('Which ring?');
  const waiting = page.hold('pob:save-memory');
  await page.click('build-coach-clear-btn');
  await switchTo('Alt');
  for (const save of [...waiting]) await save.go();
  waiting.stop();
  await switchTo('Hero');
  await ask('Which belt?');
  assert.deepEqual(saved(), [['Which belt?'], ['Which boss?', 'Which passive?', 'Which gem?', 'Which ring?']]);
});

test('RC15 a reply of the local agent that is saved meanwhile does not push out an answer that is not saved yet', async (t) => {
  let id;
  const page = await openHero(t, {
    subTab: 'coach',
    answers: { 'POST /api/build/chat': { ok: true, edition: 'public', answer: 'Take Eldritch Battery.', simRequests: [] } },
    beforeOpen: ({ agentInbox, pobBridge }) => {
      pobBridge.saveCharacterMemory('Hero', { playstyle: { primarySkills: ['Spark'] } });
      id = agentInbox.createQuestion({ feature: 'buildCoach', question: 'Which gem?', characterName: 'Hero' }).id;
    },
  });
  page.answer('pob:save-memory', () => { throw new Error('The disk is full.'); });
  await page.type('build-ask-input', 'Which passive next?');
  await page.click('build-ask-send-btn');
  page.answer('pob:save-memory', (_body, real) => real());
  page.app.agentInbox.recordAnswer(id, { answer: 'Rapid Casting details.', agentName: 'Codex' });
  await page.idle();
  const texts = ['Which passive next?', 'Take Eldritch Battery.', 'Rapid Casting details.'];
  for (const text of texts) assert.equal(page.text('build-coach-thread').split(text).length, 2, `On screen once: ${text}`);
  assert.deepEqual(page.app.pobBridge.loadCharacterMemory('Hero').chatMessages.map((m) => m.text), texts);
});

test('RC15 a coach reply without a character that arrived while the app was closed reaches the chat that asked, or Ask AI', async (t) => {
  let owned;
  const page = await openHero(t, {
    settings: agentMode(),
    beforeOpen: ({ agentInbox, pobBridge }) => {
      owned = answered(agentInbox, 'Rapid Casting details.', { feature: 'buildCoach', question: 'Which gem?' });
      answered(agentInbox, 'Comet is fine.', { feature: 'buildCoach', question: 'Is Comet good?' });
      // v1.3.26 had the ID of the question only in the text of the message that waited for the reply.
      pobBridge.saveCharacterMemory('Hero', { chatMessages: [
        { role: 'user', text: 'Which gem?', at: '2026-12-01T10:00:00.000Z' },
        { role: 'assistant', text: `Question saved for your agent as ${owned}.`, at: '2026-12-01T10:00:01.000Z' },
      ] });
    },
  });
  const replies = page.app.pobBridge.loadCharacterMemory('Hero').chatMessages.filter((m) => m.questionId === owned);
  assert.deepEqual(replies.map((m) => m.text), ['Rapid Casting details.'], 'RC14 skipped both replies at every start');
  await page.click('.tab-btn[data-tab="ask"]');
  assert.match(page.text('ask-chat-thread'), /Comet is fine\./);
  assert.doesNotMatch(page.text('ask-chat-thread'), /Rapid Casting details/);
});

test('RC15 an agent that names no character calculates for the character its question is about', async (t) => {
  const page = await openPage(t, { settings: agentMode(), clientLog: logText(...asAlt), builds: [savedBuild('Hero', { helmet: 'Hero Crown' }), savedBuild('Alt', { helmet: 'Alt Crown' })] });
  const { agentInbox, pob, hubServer } = page.app;
  const token = await page.app.invoke('overlay:get-local-api-token');
  let calculated = '';
  pob.answer = ({ xml }) => { calculated = /(\w+ Crown)/.exec(xml)[1]; return RESULT; };
  const whatIf = async (more = {}) => (await fetch(`http://127.0.0.1:${hubServer.address().port}/api/agent/pob/whatif`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-poe2-local-token': token }, body: JSON.stringify({ addNodeNames: ['Heart of Ice'], ...more }),
  })).json();

  agentInbox.createQuestion({ feature: 'buildCoach', question: 'Which gem for Hero?', characterName: 'Hero' });
  assert.deepEqual([(await whatIf()).characterName, calculated], ['Hero', 'Hero Crown'], 'RC14 used Alt, who is being played now');

  agentInbox.createQuestion({ feature: 'buildCoach', question: 'Which gem for Alt?', characterName: 'Alt' });
  calculated = '';
  const unclear = await whatIf();
  assert.deepEqual([unclear.ok, calculated], [false, '']);
  assert.match(unclear.error, /characterName/);
  assert.deepEqual([(await whatIf({ characterName: 'Alt' })).characterName, calculated], ['Alt', 'Alt Crown']);
});

test('RC15 a question nobody has answered for days does not decide which character an agent works on', async (t) => {
  const page = await openPage(t, { settings: agentMode(), clientLog: logText(...asAlt), builds: ['Hero', 'Alt', 'Old'].map((name) => savedBuild(name, { helmet: `${name} Crown` })) });
  const { agentInbox, pob, hubServer } = page.app;
  const token = await page.app.invoke('overlay:get-local-api-token');
  pob.answer = () => RESULT;
  const call = async (route, body) => (await fetch(`http://127.0.0.1:${hubServer.address().port}/api/agent/pob/${route}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-poe2-local-token': token }, body: JSON.stringify(body),
  })).json();
  const whatIf = () => call('whatif', { addNodeNames: ['Heart of Ice'] });
  const ask = (characterName, daysAgo = 0) => {
    const { jsonPath, meta } = agentInbox._findQuestionRecord(agentInbox.createQuestion({ feature: 'buildCoach', question: 'Which gem?', characterName }).id);
    fs.writeFileSync(jsonPath, JSON.stringify({ ...meta, createdAt: new Date(Date.now() - daysAgo * 86_400_000).toISOString() }));
  };
  ask('Old', 30);
  assert.equal((await whatIf()).characterName, 'Alt', 'Alt is being played');
  ask('Hero');
  ask('Old');
  assert.match((await whatIf()).error, /Hero.*Alt|Alt.*Hero/, 'The one being played is always among the choices');
  assert.equal((await call('query', { queryType: 'gems', query: 'Spark' })).ok, true, 'A gem is the same for every character');
});

test('RC15 a Build Coach question tells the local agent which character its calculations belong to', async (t) => {
  const page = await openPage(t, { settings: agentMode(), clientLog: logText(...asAlt), builds: [savedBuild('Hero'), savedBuild('Alt')] });
  const { agentInbox, hubServer } = page.app;
  const res = await fetch(`http://127.0.0.1:${hubServer.address().port}/api/build/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-poe2-local-token': await page.app.invoke('overlay:get-local-api-token') },
    body: JSON.stringify({ build: savedBuild('Hero'), question: 'Which gem is best?', league: 'Standard' }),
  });
  assert.equal(res.status, 200, await res.clone().text());
  const [{ question }] = agentInbox.listQuestions({ status: 'open' });
  assert.match(question, /This question is about "Hero": add \?name=Hero to the snapshot and "characterName": "Hero" to every PoB2 body/);
});

// ------------------------------------------------------------------------------------------------------------
// Upgrade Shopper, Quick Update and PoB2 Lab
// ------------------------------------------------------------------------------------------------------------
const advice = (title, items, more = {}) => ({ ok: true, plan: { summary: title, recommendedOption: 'B', shoppingOptions: { B: { title, items } } }, ...more });
const listed = (slot) => ({ slot, title: `${slot} upgrade`, liveListings: [{ id: `id-${slot}`, price: '1 exalted', rawItemText: HELMET_TEXT }] });
/** The game puts the item under the cursor on the clipboard and the player clicks the button. */
async function quickGear(page, text) {
  if (!page.visible('build-quick-slot-text')) await page.click('build-quick-slot-toggle-btn');
  await page.choose('build-quick-slot-select', 'Helmet');
  await page.type('build-quick-slot-text', text);
  await page.click('build-quick-slot-apply-btn');
}
const savedHelmet = (page) => page.app.pobBridge.loadSavedBuild('Hero').equipped.Helmet.name;

test('RC15 Sol P2-10 a new plan never shows the calculated numbers of the plan before it', async (t) => {
  const page = await openHero(t, { subTab: 'shopper', answers: { 'POST /api/build/advise': advice('Helmet and boots', [listed('Helmet'), listed('Boots')]) } });
  page.app.pob.answer = ({ cmd }) => ({ ...RESULT, dpsDeltaPct: cmd === 'SIMULATE_BUNDLE' ? 77 : 5 });
  await page.click('build-generate-btn');
  assert.match(page.text('shopper-bundle-sim-slot'), /77/);

  page.answer('POST /api/build/advise', advice('A ring', [{ slot: 'Ring 1', title: 'Ring upgrade', liveListings: [] }]));
  await page.click('build-generate-btn');
  assert.match(page.text('build-recs-main'), /A ring/);
  assert.equal(page.el('shopper-bundle-sim-slot').textContent.trim(), '', 'RC14 showed +77% DPS for the ring');
  assert.doesNotMatch(page.text('build-recs-main'), /77/);
});

test('RC15 Sol P2-11 the recommended bundle on screen stays inside the budget the player entered', async (t) => {
  const ring = (slot) => ({ slot, kind: 'Rare Blueprint', title: `${slot} upgrade`, tradeCategory: 'accessory.ring', estimatedCost: '4 div', why: 'More damage.' });
  const items = [ring('Ring 1'), ring('Ring 2'), { ...ring('Amulet'), tradeCategory: 'accessory.amulet' }];
  const page = await openHero(t, { subTab: 'shopper', settings: WITH_AI, ai: [{ summary: 'Three pieces', recommendedOption: 'B', recommendedReason: 'Best value.', shoppingOptions: { B: { title: 'Jewellery', totalEstimatedCost: '12 div', why: 'All three together.', items } } }] });
  await page.click('build-generate-btn');
  const shown = page.text('build-recs-main');
  assert.match(shown, /1-5 div/);
  assert.match(shown, /Jewellery/);
  assert.doesNotMatch(shown, /12 div/, 'RC14 recommended 12 Divine Orbs for a budget of 5');
  const total = page.text('.build-option-details[data-opt-key="B"] .build-option-summary .build-item-summary-right');
  assert.match(total, /^up to 5 div/);
});

test('RC15 Opus F7 Quick Gear only takes the text of an item', async (t) => {
  const page = await openHero(t);
  await quickGear(page, 'see you at the hideout in five minutes');
  assert.equal(savedHelmet(page), 'Old Crown', 'RC14 saved the chat text as a helmet');
  assert.equal(page.toasts.at(-1)[0], 'No Item Found — Gear Not Changed');
  await quickGear(page, HELMET_TEXT);
  assert.equal(savedHelmet(page), 'New Crown');
});

test('RC15 Opus F9 the Lab is calculated again after a quick update, and never asks for an import that is not needed', async (t) => {
  const LAB = { ok: true, supportGems: { mainSkill: 'Spark', socketGroupIndex: 1, availableNow: [{ name: 'Rapid Casting', tier: 3, dpsDeltaPct: 7 }] }, anointments: [] };
  const page = await openHero(t, { subTab: 'lab', config: { pobLabAutoMode: 'always' }, answers: { 'GET /api/build/emotion-prices': { ok: true, emotions: {} } } });
  let runs = 0;
  page.app.pob.answer = ({ cmd }) => { runs += cmd === 'LAB_REPORT' ? 1 : 0; return cmd === 'LAB_REPORT' ? LAB : { ok: true }; };
  await page.click('build-lab-refresh-btn');
  assert.match(page.text('build-lab-content'), /Rapid Casting/);
  const before = runs;
  await quickGear(page, HELMET_TEXT);
  await page.advance(3000);
  assert.equal(runs, before + 1, 'RC14 left the Lab empty');
  assert.match(page.text('build-lab-content'), /Rapid Casting/);

  // Where the Lab only runs when asked, it says so instead of asking for an import.
  const manual = await openHero(t, { subTab: 'lab' });
  assert.match(manual.text('build-lab-content'), /No PoB2 Lab Numbers for This Build Yet.*Click 🔄 Refresh Lab above/);
});

test('RC15 Opus P3-16 a double click on a quick update saves once and reports no build change', async (t) => {
  const page = await openHero(t);
  await page.click('build-quick-slot-toggle-btn');
  await page.choose('build-quick-slot-select', 'Helmet');
  await page.type('build-quick-slot-text', HELMET_TEXT);
  const saving = page.hold('pob:save-build');
  await page.click('build-quick-slot-apply-btn');
  page.el('build-quick-slot-apply-btn').click();
  await page.idle();
  assert.equal(saving.length, 1);
  await saving[0].go();
  assert.equal(savedHelmet(page), 'New Crown');
  assert.deepEqual(page.toasts.filter(([title]) => /Cancelled/.test(title)), []);
});

test('RC15 Opus P3-13 Quick Help and the Lab say when their result came too late or failed', async (t) => {
  const page = await openHero(t, { answers: { 'GET /api/build/emotion-prices': { ok: true, emotions: {} } } });
  const asking = page.hold('POST /api/build/goal-triage');
  await page.click('.build-goal-quick-btn[data-goal="dying"]');
  await quickGear(page, HELMET_TEXT);
  await asking[0].answer({ ok: true, recommendations: [] });
  assert.match(page.text('build-goal-result'), /its answer no longer fits\. Click a goal again/, 'RC14 closed the box without a word');

  page.app.pob.answer = ({ cmd }) => (cmd === 'LAB_REPORT' ? { ok: false, error: 'the worker ran out of memory' } : { ok: true });
  await page.click('.build-subtab-btn[data-bsub="lab"]');
  await page.click('build-lab-refresh-btn');
  assert.deepEqual(page.toasts.at(-1), ['No New PoB2 Lab Numbers', 'PoB2 could not finish: the worker ran out of memory. Click Refresh Lab to run it again.']);
});

test('RC15 Opus P3-15 the notice that a guide is being read goes away with it', async (t) => {
  const page = await openHero(t, { subTab: 'shopper' });
  const reading = page.hold('POST /api/build/target');
  await page.type('build-target-input', 'https://pobb.in/A');
  await page.click('build-target-save-btn');
  assert.match(page.text('build-advisor-status'), /Reading your Build Guide/);
  await page.click('build-target-clear-btn');
  await reading[0].answer({ ok: true, target: { label: 'Guide A' } });
  assert.equal(page.text('build-advisor-status'), '', 'RC14 kept reading forever');
});

// ------------------------------------------------------------------------------------------------------------
// Price tab and settings
// ------------------------------------------------------------------------------------------------------------
const RING_TEXT = 'Item Class: Rings\nRarity: Rare\nDoom Loop\nGold Ring\n--------\nItem Level: 80\n--------\n+80 to maximum Life';
const PRICE_ANSWERS = {
  'POST /api/item/parse': ({ itemText }) => ({ ok: true, item: { raw: itemText, name: 'Doom Loop', baseType: 'Gold Ring', rarity: 'Rare', itemClass: 'Rings', mods: [] }, autoPriceEligible: true }),
  'POST /api/trade/auto-price': { ok: false },
};
const leagues = (...ids) => ({ ok: true, leagues: ids.map((id) => ({ id, text: id })) });
/** The player presses the price-check key over a ring. */
const checkRing = (page) => page.receive('overlay:open-price-check', { itemText: RING_TEXT });

test('RC15 Opus F8 the Price tab follows the league from Settings, also one that Trade does not list', async (t) => {
  const page = await openPage(t, { settings: { poe2League: 'My Private League' }, answers: { ...PRICE_ANSWERS, 'GET /api/trade/leagues': leagues('Standard', 'Hardcore', 'Conquerors of Wraeclast') } });
  await page.receive('overlay:open-drawer', { tab: 'price' });
  await checkRing(page);
  const asked = () => page.sent('POST /api/trade/auto-price').map(({ league }) => league);
  assert.deepEqual([page.el('price-league-select').value, asked()], ['My Private League', ['My Private League']]);
  assert.doesNotMatch(page.text('price-auto-status'), /Checking comparable equipment/, 'RC14 kept checking forever');

  await page.click('.tab-btn[data-tab="settings"]');
  await page.type('set-poe2-league', 'Hardcore');
  await page.click('save-client-settings-btn');
  await page.click('.tab-btn[data-tab="price"]');
  await checkRing(page);
  assert.deepEqual([page.el('price-league-select').value, asked().at(-1)], ['Hardcore', 'Hardcore'], 'RC14 needed a restart');

  // A league picked in the Price tab itself stays.
  await page.choose('price-league-select', 'Standard');
  await checkRing(page);
  assert.equal(asked().at(-1), 'Standard');
});

test('RC15 Opus F8 leagues that Trade could not name at first are asked for again', async (t) => {
  const page = await openPage(t, { answers: { ...PRICE_ANSWERS, 'GET /api/trade/leagues': leagues('Standard', 'Hardcore') } });
  await page.receive('overlay:open-drawer', { tab: 'price' });
  await checkRing(page);
  page.answer('GET /api/trade/leagues', leagues('Standard', 'Hardcore', 'New League'));
  await checkRing(page);
  await page.choose('price-league-select', 'New League');
  const before = page.sent('GET /api/trade/leagues').length;
  await checkRing(page);
  assert.equal(page.sent('GET /api/trade/leagues').length, before, 'A complete list is not asked for again');
});

test('RC15 Sol P2-12 the app closes the price requests of an item or league it no longer shows', async (t) => {
  const page = await openPage(t, { answers: { ...PRICE_ANSWERS, 'GET /api/trade/leagues': leagues('Standard', 'Hardcore', 'Conquerors of Wraeclast') } });
  await page.receive('overlay:open-drawer', { tab: 'price' });
  const pricing = page.hold('POST /api/trade/auto-price');
  await checkRing(page);
  await checkRing(page);
  assert.deepEqual(pricing.map(({ entry }) => entry.aborted), [true, false], 'the first item is gone');
  await page.choose('price-league-select', 'Standard');
  assert.equal(pricing[1].entry.aborted, true, 'the league is another one');
  assert.doesNotMatch(page.text('price-auto-status'), /abort/i);

  const searching = page.hold('POST /api/trade/search');
  await page.click('price-search-btn');
  await checkRing(page);
  assert.equal(searching[0].entry.aborted, true);
  assert.equal(page.el('price-search-btn').disabled, false);
});

test('RC15 Opus P3-14 settings that could not be saved are reported', async (t) => {
  const page = await openPage(t);
  await page.receive('overlay:open-drawer', { tab: 'settings' });
  page.answer('overlay:save-client-config', () => { throw new Error('The disk is full.'); });
  await page.click('save-client-settings-btn');
  assert.equal(page.toasts.at(-1)[0], 'Settings Not Saved');
  assert.match(page.toasts.at(-1)[1], /The disk is full\./);
  assert.match(page.text('save-client-settings-btn'), /Not Saved/);
});

test('RC15 Opus P3-7 a quick gear edit made in an older version survives the next quick gear edit', async (t) => {
  const old = oldBuild('Hero', { name: 'Hero' });
  old.equipped.Belt = { slot: 'Belt', rarity: 'Rare', name: 'Quick Belt', baseType: 'Quick Belt', itemLevel: 70, quality: 0, mods: ['+90 to maximum Life'], openSlots: 5, runes: [], corrupted: false };
  const page = await openHero(t, { builds: [], files: { 'builds/Hero.json': old, 'builds/Hero.memory.json': { characterName: 'Hero', playstyle: { primarySkills: ['Spark'] } } } });
  // PoB2 puts the new helmet in its copy of the build, which never had the belt.
  page.app.pob.answer = () => ({ ...RESULT, exportedXml: pobXml({ name: 'Hero', helmet: 'New Crown' }) });
  await quickGear(page, HELMET_TEXT);
  const { Helmet, Belt } = page.app.pobBridge.loadSavedBuild('Hero').equipped;
  assert.deepEqual([Helmet.name, Belt?.name], ['New Crown', 'Quick Belt'], 'RC14 dropped the belt');
});

// ------------------------------------------------------------------------------------------------------------
// Running from source, and the release check
// ------------------------------------------------------------------------------------------------------------
test('RC15 taking over the data of earlier source runs is finished by the next start when it was cut short', (t) => {
  const dir = fs.mkdtempSync(path.join(isolated.root, 'source-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const old = path.join(dir, 'Electron');
  const current = path.join(dir, 'poe2-companion-public');
  const files = {
    'builds/Hero.json': '{"characterName":"Hero"}', 'builds/Mage.json': '{"characterName":"Mage"}', 'data/settings.json': '{"league":"Hardcore"}',
    'overlay-config.json': JSON.stringify({ legalAcceptance: makeLegalAcceptance(true, '1.3.26') }),
  };
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(old, name)), { recursive: true });
    fs.writeFileSync(path.join(old, name), content);
  }
  // The computer is switched off after each possible step: nothing after it happens, not even the clean-up.
  const steps = ['cpSync', 'renameSync', 'rmSync'];
  const real = Object.fromEntries(steps.map((name) => [name, fs[name]]));
  let finished = false;
  for (let lastStep = 1; !finished; lastStep += 1) {
    real.rmSync(current, { recursive: true, force: true });
    fs.mkdirSync(current);
    const app = () => { const paths = { appData: dir, userData: current }; return { isPackaged: false, getPath: (name) => paths[name], setPath: (name, to) => { paths[name] = to; } }; };
    let done = 0;
    for (const name of steps) t.mock.method(fs, name, (...args) => { done += 1; if (done > lastStep) throw new Error('switched off'); return real[name](...args); });
    t.mock.method(console, 'warn', () => {});
    try { adoptOldSourceData(app()); } catch { /* switched off */ }
    t.mock.restoreAll();
    finished = done <= lastStep;

    const next = app();
    adoptOldSourceData(next);
    assert.equal(next.getPath('userData'), current);
    for (const [name, content] of Object.entries(files)) {
      assert.equal(fs.existsSync(path.join(current, name)) && fs.readFileSync(path.join(current, name), 'utf8'), content, `${name} after a stop at step ${lastStep}`);
    }
    assert.deepEqual(fs.readdirSync(current).sort(), ['builds', 'data', 'overlay-config.json']);
  }
});

test('RC15 the release check on its own accepts only signed files with their checksum list', { skip: fNoSevenZip }, async (t) => {
  const release = await fBuildRelease(t);
  fs.mkdirSync(path.join(release.root, 'scripts'));
  const script = path.join(release.root, 'scripts', 'verify-dist-signatures.js');
  fs.copyFileSync(path.join(F_ROOT, 'scripts', 'verify-dist-signatures.js'), script);
  const run = (...args) => spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8', env: { ...process.env, NODE_PATH: F_MODULES, ELECTRON_BUILDER_7ZIP_PATH: F_SEVEN_ZIP, ALLOW_UNSIGNED_DEV: '1', REQUIRE_CODE_SIGN: '' },
  });
  assert.equal(run('--finalize').status, 0, 'Building an unsigned development version still works');
  const upload = run();
  assert.equal(upload.status, 1, 'RC14 called the same files ready for upload');
  assert.match(upload.stderr, /Authenticode signature/);
});

test('RC15 the release check finds a dependency whose own start file is missing', { skip: fNoSevenZip }, async (t) => {
  const release = await fBuildRelease(t);
  await fPackAsar(release, { edit: (staging) => fs.rmSync(path.join(staging, 'node_modules/express/node_modules/bytes/index.js')) });
  await assert.rejects(fVerify(release, { finalize: true }), /missing index\.js of the dependency bytes@3\.1\.2/);
});

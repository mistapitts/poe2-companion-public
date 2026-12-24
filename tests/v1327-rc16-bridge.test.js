'use strict';

// Path of Building 2 bridge: guided import, installer download, saved builds and character memory. Everything
// goes through the real main process with an isolated data folder; see helpers/main-app.js for what is replaced.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
require('./helpers/isolated-env');

const { startMainApp } = require('./helpers/main-app');
const { pobCode, pobXml, savedBuild } = require('./helpers/renderer-page');

const imported = (app) => app.sentTo('overlay:pob-imported').map(({ build }) => [build.characterName, build.level]);
const load = async (app, name) => (await app.invoke('pob:load-build', name)).build;
const saveMemory = (app, characterName, patch) => app.invoke('pob:save-memory', { characterName, patch });
const buildFile = (app, name) => path.join(app.userData, 'builds', name);
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const message = (role, text, minute, more = {}) => ({ role, text, at: `2026-12-22T10:${String(minute).padStart(2, '0')}:00.000Z`, source: 'coach', ...more });
const texts = (messages) => messages.map((m) => m.text);

/** The app with a saved level 92 Hero. The two timers of a guided import only run when the test says so. */
async function startWithHero(t, { build = {}, ...options } = {}) {
  const app = await startMainApp(t, { files: { 'builds/Hero.json': savedBuild('Hero', { level: 92, build }) }, ...options });
  const startTimer = globalThis.setInterval;
  const ticks = {};
  globalThis.setInterval = (fn, ms, ...args) => {
    if (ms !== 450 && ms !== 750) return startTimer(fn, ms, ...args);
    ticks[ms] = fn;
    return startTimer(() => {}, 1e6);
  };
  t.after(() => app.pobBridge.stopGuideSession());
  return Object.assign(app, {
    startGuide: async () => {
      assert.equal((await app.pobBridge.startGuideSession('Hero')).ok, true);
      await app.sleep(50); // The times of files lag up to 16 ms behind the clock. No player saves a build that fast.
    },
    lookAtWindow: async (times = 1) => { for (let i = 0; i < times; i += 1) await ticks[450](); },
    lookForCopies: async (times = 1) => { for (let i = 0; i < times; i += 1) await ticks[750](); },
    copyInPob: async (options2) => { app.clipboard.setText(pobCode({ name: 'Hero', ...options2 })); await ticks[750](); },
    clickImport: () => app.pobBridge.importFromClipboardNow({ manualTrigger: true }),
  });
}

/** Lets reading one file fail like a file that another program holds. */
function lockFile(t, file, { times = Infinity } = {}) {
  const read = fs.readFileSync;
  let left = times;
  const mock = t.mock.method(fs, 'readFileSync', (target, ...args) => {
    if (left > 0 && path.resolve(String(target)) === path.resolve(file)) {
      left -= 1;
      throw Object.assign(new Error(`EBUSY: resource busy or locked, open '${target}'`), { code: 'EBUSY' });
    }
    return read(target, ...args);
  });
  return { unlock: () => mock.mock.restore() };
}

// ------------------------------------------------------------------------------------------------------------
// Installing and opening Path of Building 2
// ------------------------------------------------------------------------------------------------------------
const MIB = 1024 ** 2;
const INSTALLER = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(3 * MIB, 7)]);

/** Real time for the streams while setTimeout stands still. */
async function settle() {
  const end = performance.now() + 60;
  while (performance.now() < end) await new Promise(setImmediate);
}

/** GitHub with a release of the given size. The test hands out the download piece by piece. */
function fakeGithub(t, app, { size = Math.round(444.6 * MIB), digest = crypto.createHash('sha256').update(INSTALLER).digest('hex') } = {}) {
  const temp = path.join(app.dir, 'temp');
  fs.mkdirSync(temp);
  const { TEMP, TMP } = process.env;
  Object.assign(process.env, { TEMP: temp, TMP: temp });
  t.after(() => Object.assign(process.env, { TEMP, TMP }));
  const github = { temp, controller: null, leftovers: () => fs.readdirSync(temp).filter((f) => /Setup/.test(f)) };
  t.mock.method(globalThis, 'fetch', async (url, { signal } = {}) => {
    if (/api\.github\.com/.test(url)) {
      const link = 'https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/releases/download/v0.27.0/PathOfBuildingCommunity-PoE2-Setup.exe';
      return Response.json({ assets: [{ name: 'PathOfBuildingCommunity-PoE2-Setup.exe', browser_download_url: link, digest: `sha256:${digest}`, size }] });
    }
    const body = new ReadableStream({ start: (controller) => { github.controller = controller; } });
    signal?.addEventListener('abort', () => github.controller.error(signal.reason));
    const res = new Response(body, { headers: { 'content-length': String(size) } });
    Object.defineProperty(res, 'url', { value: 'https://release-assets.githubusercontent.com/setup.exe' });
    return res;
  });
  // helpers/main-app.js switches installing off, so this is the real method behind it.
  github.install = () => Object.getPrototypeOf(Object.getPrototypeOf(app.pobBridge)).installAndLaunch.call(app.pobBridge, 'Hero');
  github.progress = () => app.sentTo('overlay:pob-install-progress').map((p) => p.message);
  return github;
}

test('RC16 the current PoB2 installer of 445 MB is downloaded, also over a slow line, with its progress shown', async (t) => {
  const app = await startMainApp(t);
  const github = fakeGithub(t, app);
  fs.writeFileSync(path.join(github.temp, 'PathOfBuildingCommunity-PoE2-Setup-1760000000000-0a1b2c3d.exe'), 'left by an earlier run');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const installing = github.install();
  await app.waitFor(() => github.controller || /error/i.test(github.progress().at(-1)), 'the download');
  // Four pieces, 50 seconds apart: longer than two minutes, but never without progress for a whole minute.
  for (let i = 0; i < 4; i += 1) {
    github.controller?.enqueue(INSTALLER.subarray(Math.ceil((INSTALLER.length * i) / 4), Math.ceil((INSTALLER.length * (i + 1)) / 4)));
    await settle();
    t.mock.timers.tick(50_000);
  }
  try { github.controller?.close(); } catch { /* the app gave up */ }
  const result = await installing;
  assert.deepEqual([result.ok, result.error], [true, undefined], 'RC15 refused every current release');
  assert.equal(result.verification.verifiedBy, 'github-release-sha256');
  const [installer] = app.opened;
  assert.deepEqual(fs.readFileSync(installer), INSTALLER);
  assert.deepEqual(github.leftovers(), [path.basename(installer)], 'The installer of an earlier run is gone');
  assert.ok(github.progress().includes('Downloading Path of Building (PoE2)... 2 of 445 MB'), github.progress().join('\n'));
});

test('RC16 a PoB2 download that stands still ends with a plain message and leaves no file', async (t) => {
  const app = await startMainApp(t);
  const github = fakeGithub(t, app, { size: 200 * MIB });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let result = null;
  github.install().then((res) => { result = res; });
  await app.waitFor(() => github.controller, 'the download');
  github.controller.enqueue(INSTALLER.subarray(0, MIB));
  await settle();
  t.mock.timers.tick(61_000);
  await app.waitFor(() => result, 'the end of the download');
  assert.deepEqual(result, { ok: false, error: 'The download stopped. Check your internet connection and try again.' });
  assert.deepEqual([github.leftovers(), app.opened], [[], []]);
});

test('RC16 a PoB2 installer that is too big or does not match its checksum is still refused', async (t) => {
  const app = await startMainApp(t);
  const tooBig = fakeGithub(t, app, { size: 5000 * MIB });
  assert.match((await tooBig.install()).error, /size limit/);
  t.mock.restoreAll();
  fs.rmSync(tooBig.temp, { recursive: true });
  const changed = fakeGithub(t, app, { digest: '0'.repeat(64) });
  const installing = changed.install();
  await app.waitFor(() => changed.controller, 'the download');
  changed.controller.enqueue(INSTALLER);
  changed.controller.close();
  assert.match((await installing).error, /digest mismatch/);
  assert.deepEqual([changed.leftovers(), app.opened], [[], []]);
});

test('RC16 a minimized PoB2 is brought back instead of starting a second one', async (t) => {
  const started = [];
  t.mock.method(childProcess, 'spawn', (exe) => {
    started.push(path.basename(exe));
    const child = Object.assign(new EventEmitter(), { pid: 4242, unref() {} });
    setImmediate(() => child.emit('spawn'));
    return child;
  });
  const app = await startMainApp(t);
  for (const file of ['Path of Building-PoE2.exe', 'lua51.dll', 'Launch.lua']) fs.writeFileSync(path.join(app.dir, 'pob2', file), '');
  app.helper.replies.FOCUS_POB = 'focused';
  // helpers/main-app.js never starts PoB2, so this is the real method behind it.
  const launch = () => Object.getPrototypeOf(Object.getPrototypeOf(app.pobBridge)).launchPobIfNeeded.call(app.pobBridge);
  app.helper.replies.POB_WINDOW = 'minimized';
  assert.deepEqual(await launch(), { ok: true, alreadyRunning: true });
  assert.deepEqual([started, app.helper.sent('FOCUS_POB').length], [[], 1]);
  app.helper.replies.POB_WINDOW = 'not-found';
  assert.equal((await launch()).alreadyRunning, false);
  assert.deepEqual(started, ['Path of Building-PoE2.exe']);
});

// ------------------------------------------------------------------------------------------------------------
// When a guided import ends
// ------------------------------------------------------------------------------------------------------------
test('RC16 a guided import ends when PoB2 never opens, and says so', async (t) => {
  const app = await startWithHero(t);
  await app.startGuide();
  await app.lookAtWindow(40);
  assert.equal(app.pobBridge.sessionActive, true, 'PoB2 may need a while to start');
  await app.lookAtWindow(40);
  assert.equal(app.pobBridge.sessionActive, false, 'RC15 went on unseen');
  await app.copyInPob({ level: 93 });
  assert.deepEqual([imported(app), (await load(app, 'Hero')).level], [[], 92]);
  assert.match(app.sentTo('overlay:pob-install-progress').at(-1).message, /Path of Building 2 did not open/);
});

test('RC16 a guided import goes on while PoB2 is minimized, but a code copied meanwhile is not from PoB2', async (t) => {
  const app = await startWithHero(t);
  app.helper.replies.POB_WINDOW = '10,10,900,700,1';
  await app.startGuide();
  await app.lookAtWindow();
  app.helper.replies.POB_WINDOW = 'minimized';
  await app.lookAtWindow(100);
  assert.equal(app.pobBridge.sessionActive, true, 'RC15 ended the import');
  await app.copyInPob({ level: 94 });
  assert.deepEqual(imported(app), []);
  app.helper.replies.POB_WINDOW = '10,10,900,700,1';
  await app.lookAtWindow();
  await app.lookForCopies(2);
  assert.deepEqual(imported(app), []);
  await app.copyInPob({ level: 93 });
  assert.deepEqual(imported(app), [['Hero', 93]]);

  await app.startGuide();
  await app.lookAtWindow();
  app.helper.replies.POB_WINDOW = 'not-found';
  await app.lookAtWindow(35);
  assert.equal(app.pobBridge.sessionActive, false, 'PoB2 was closed');
});

// ------------------------------------------------------------------------------------------------------------
// Which copies count
// ------------------------------------------------------------------------------------------------------------
test('RC16 a text that the app put on the clipboard, or that changes while it is read, is never a new copy', async (t) => {
  const app = await startWithHero(t);
  const state = { ownWrite: false, recoveryPending: false };
  app.winInput.getClipboardState = async () => ({ sequence: app.clipboard.state.sequence, ...state });
  app.clipboard.setText(pobCode({ name: 'Hero', level: 93 }));
  await app.startGuide();

  state.recoveryPending = true; // a chat command could not give the clipboard back yet
  await app.copyInPob({ level: 94 });
  Object.assign(state, { ownWrite: true, recoveryPending: false });
  await app.copyInPob({ level: 95 });
  await app.lookForCopies(2);
  assert.deepEqual(imported(app), [], 'RC15 took the text that was put back for a new copy');

  // The app writes between the question who wrote it and the reading of the text.
  state.ownWrite = false;
  const readText = app.clipboard.api.readText;
  app.clipboard.api.readText = async () => {
    const text = await readText();
    app.clipboard.api.readText = readText;
    state.ownWrite = true;
    app.clipboard.setText(pobCode({ name: 'Hero', level: 96 }));
    return text;
  };
  await app.copyInPob({ level: 95 });
  await app.lookForCopies(2);
  assert.deepEqual([imported(app), (await load(app, 'Hero')).level], [[], 92]);

  state.ownWrite = false;
  await app.copyInPob({ level: 96, helmet: 'New Crown' });
  assert.deepEqual(imported(app), [['Hero', 96]], 'What the player copies still counts');
});

test('RC16 a code from one of the app\'s own Copy buttons is not imported by itself', async (t) => {
  const app = await startWithHero(t);
  await app.startGuide();
  const own = pobCode({ name: 'Hero', level: 93, helmet: 'Simulated Crown' });
  app.pobBridge.noteOwnClipboardText?.(own);
  app.clipboard.setText(own);
  await app.lookForCopies(2);
  assert.deepEqual(imported(app), []);
  await app.copyInPob({ level: 93 });
  assert.deepEqual(imported(app), [['Hero', 93]]);
});

// ------------------------------------------------------------------------------------------------------------
// Imports that would cost the player something
// ------------------------------------------------------------------------------------------------------------
const TREE_ONLY = (level) => pobXml({ name: 'Hero', level }).replace(/<Skill .*<\/Skill>/gs, '').replace(/<Item id[\s\S]*<\/Item>/, '');

test('RC16 a guided import asks before a lower level or an incomplete build replaces the saved one, and keeps that one', async (t) => {
  const app = await startWithHero(t);
  await app.startGuide();
  await app.copyInPob({ level: 70 });
  assert.deepEqual([imported(app), (await load(app, 'Hero')).level], [[], 92], 'RC15 replaced it without a word');
  assert.equal(app.pobBridge.statusMessage, 'This build of Hero is only level 70 (your saved build is level 92), so your saved build was kept. To replace your saved build anyway, click "Import Copied Build".');
  assert.equal(app.pobBridge.steps[app.pobBridge.stepIndex].id, 'generate-copy', 'The step with that button');
  await app.clickImport();
  assert.deepEqual(imported(app), [], 'A double click on "Next Step" is no answer');
  await app.sleep(1050);
  await app.clickImport();
  assert.deepEqual([imported(app), (await load(app, 'Hero')).level], [[['Hero', 70]], 70], 'e.g. a new character with an old name');
  assert.equal(readJson(buildFile(app, 'Hero.json.bak')).level, 92);

  // From now on everything is as usual, also with other gear and passives on the same level.
  await app.startGuide();
  await app.copyInPob({ level: 70, helmet: 'New Crown' });
  assert.equal(imported(app).length, 2);
});

test('RC16 a build without gear and skills does not replace a complete one, whether it was copied or saved in PoB2', async (t) => {
  const app = await startWithHero(t);
  await app.startGuide();
  app.clipboard.setText(require('node:zlib').deflateSync(Buffer.from(TREE_ONLY(93))).toString('base64url'));
  await app.lookForCopies();
  assert.match(app.pobBridge.statusMessage, /^This build of Hero has no gear and no skills, so your saved build was kept\. If you missed a button/);
  const kept = await load(app, 'Hero');
  assert.deepEqual([imported(app), kept.level, kept.equipped.Helmet.name], [[], 92, 'Old Crown']);

  // The next try is judged on its own, and the button never imports something else than the guide asked about.
  fs.writeFileSync(path.join(app.pobBuilds, 'Hero.xml'), pobXml({ name: 'Hero', level: 71 }));
  await app.lookForCopies();
  assert.match(app.pobBridge.statusMessage, /only level 71/);
  await app.sleep(1050);
  await app.clickImport();
  assert.deepEqual(imported(app), [['Hero', 71]]);

  // Somebody without a saved build loses nothing.
  await app.pobBridge.startGuideSession('Mage');
  app.clipboard.setText(pobCode({ name: 'Mage', level: 3 }));
  await app.lookForCopies();
  assert.deepEqual(imported(app).at(-1), ['Mage', 3]);
});

test('RC16 a PoB2 file or a saved build that is locked for a moment is imported at the next look', async (t) => {
  const app = await startWithHero(t);
  await app.startGuide();
  const file = path.join(app.pobBuilds, 'Hero.xml');
  fs.writeFileSync(file, pobXml({ name: 'Hero', level: 93 }));
  const pob = lockFile(t, file);
  await app.lookForCopies(2);
  assert.deepEqual(imported(app), []);
  pob.unlock();
  const saved = lockFile(t, buildFile(app, 'Hero.json'));
  await app.lookForCopies();
  assert.match(app.pobBridge.statusMessage, /^This build was not imported\. Hero\.json cannot be read right now/);
  saved.unlock();
  await app.lookForCopies();
  assert.deepEqual([imported(app), (await load(app, 'Hero')).level], [[['Hero', 93]], 93], 'RC15 never looked at the file again');
});

// ------------------------------------------------------------------------------------------------------------
// Builds saved by older versions
// ------------------------------------------------------------------------------------------------------------
test('RC16 a Quick Gear edit of v1.3.26 survives the update when the item has the same name', async (t) => {
  const pasted = (mods, more = {}) => ({
    slot: 'Helmet', rarity: 'Rare', name: 'Old Crown', baseType: 'Old Crown', itemLevel: 70, quality: 0, mods, openSlots: 5, runes: [], corrupted: false, ...more,
  });
  const helmetAfterUpdate = async (helmet) => {
    const old = { ...savedBuild('Hero'), parserVersion: undefined, equipped: { Helmet: helmet } };
    const app = await startMainApp(t, { files: { 'builds/Hero.json': old } });
    await load(app, 'Hero');
    const stored = readJson(buildFile(app, 'Hero.json'));
    assert.ok(stored.parserVersion >= 2, 'The build was updated');
    return [stored.equipped.Helmet.mods.filter((line) => /\w/.test(line)), Boolean(stored.pendingQuickEdits?.gear?.Helmet), stored.quickSwapPendingReimport];
  };
  assert.deepEqual(await helmetAfterUpdate(pasted(['+90 to maximum Life'])), [['+90 to maximum Life'], true, true], 'RC15 went back to +50');
  const removed = await helmetAfterUpdate(pasted([]));
  assert.deepEqual(removed, [[], true, true], 'A modifier can also be gone');
  const same = await helmetAfterUpdate(pasted(['Level: 65', '+50(40-59) to maximum Life']));
  assert.deepEqual(same, [['+50 to maximum Life'], false, false], 'This item is already in the PoB2 build');
});

test('RC16 an agent\'s answer reaches a character that got its real name after the question', async (t) => {
  const label = 'Stormweaver (Lvl 80)';
  const app = await startMainApp(t, {
    files: {
      'builds/old.json': { ...savedBuild('Hero'), characterName: label, pobCharacterHash: undefined },
      'builds/old.memory.json': { characterName: label, chatMessages: [message('user', 'Which boots?', 1)] },
    },
  });
  assert.equal((await load(app, 'Hero')).characterName, 'Hero');
  const answer = { ...message('assistant', 'Buy boots with 30% speed.', 5), questionId: 'q_boots', answeredAt: '2026-12-22T10:05:00.000Z' };
  assert.equal((await saveMemory(app, label, { upsertLocalAgentMessage: answer })).characterName, 'Hero');
  // An import replaces the build, not the memory of its former name.
  await app.invoke('pob:save-build', savedBuild('Hero', { level: 81 }));
  const shopper = { feature: 'upgradeShopper', questionId: 'q_shop', answer: 'Buy a ring.', answerRevision: 1 };
  assert.equal((await saveMemory(app, label, { upsertFeatureAnswer: shopper })).characterName, 'Hero');
  const memory = await app.invoke('pob:load-memory', 'Hero');
  assert.deepEqual([texts(memory.chatMessages), memory.featureAnswers.upgradeShopper.length], [['Which boots?', 'Buy boots with 30% speed.'], 1]);
  assert.deepEqual(fs.readdirSync(buildFile(app, '')).sort(), ['Hero.json', 'Hero.memory.json'], 'RC15 wrote a file nobody reads');
});

// ------------------------------------------------------------------------------------------------------------
// Coach chat
// ------------------------------------------------------------------------------------------------------------
test('RC16 an older chat from the page neither removes a newer answer nor brings back a cleared chat', async (t) => {
  const app = await startMainApp(t);
  const first = [message('user', 'Question 1', 1), message('assistant', 'Answer 1', 2)];
  const second = [message('user', 'Question 2', 3), message('assistant', 'Answer 2', 4)];
  // The first answer could not be saved, so the page sends it again with whatever it saves next.
  await saveMemory(app, 'Hero', { chatMessages: second });
  let memory = await saveMemory(app, 'Hero', { chatMessages: first, playstyle: { focusTick: 5 } });
  assert.deepEqual([texts(memory.chatMessages), memory.playstyle.focusTick], [['Question 1', 'Answer 1', 'Question 2', 'Answer 2'], 5]);

  // The page clears the chat it knows. Its archive is older than the saved one, too.
  await saveMemory(app, 'Hero', { chatMessages: [...first, ...second, message('user', 'Question 3', 5)] });
  memory = await saveMemory(app, 'Hero', { chatMessages: [], chatArchive: first, clearChatExplicit: true });
  assert.deepEqual([memory.chatMessages, texts(memory.chatArchive).sort()], [[], ['Answer 1', 'Answer 2', 'Question 1', 'Question 2', 'Question 3']]);
  memory = await saveMemory(app, 'Hero', { chatMessages: [], chatArchive: [], clearChatExplicit: true });
  assert.equal(memory.chatArchive.length, 5, 'An older archive takes nothing away');

  // The old chat arrives once more, this time with a new question.
  memory = await saveMemory(app, 'Hero', { chatMessages: [...first, message('user', 'Question 4', 6)], playstyle: { focusTick: 6 } });
  assert.deepEqual([texts(memory.chatMessages), memory.chatArchive.length, memory.playstyle.focusTick], [['Question 4'], 5, 6]);

  // An answer to a question from before the clearing is not lost either.
  memory = await saveMemory(app, 'Hero', { chatMessages: [message('assistant', 'Paid answer', 7)], expectedChatClearGen: 0 });
  assert.deepEqual([texts(memory.chatMessages), memory.chatArchive.at(-1).text], [['Question 4'], 'Paid answer']);
});

test('RC16 messages that moved to the archive are not doubled by an older chat', async (t) => {
  const app = await startMainApp(t);
  const many = Array.from({ length: 24 }, (_, i) => message(i % 2 ? 'assistant' : 'user', `Message ${i + 1}`, i + 1));
  await saveMemory(app, 'Hero', { chatMessages: many });
  await saveMemory(app, 'Hero', { chatMessages: [...many, message('user', 'Message 25', 25), message('assistant', 'Message 26', 26)] });
  const memory = await saveMemory(app, 'Hero', { chatMessages: [...many, message('user', 'Message 27', 27)] });
  assert.deepEqual(texts([...memory.chatArchive, ...memory.chatMessages]), Array.from({ length: 27 }, (_, i) => `Message ${i + 1}`));
  assert.equal(memory.chatMessages.length, 24);
});

test('RC16 clearing the chat keeps long answers and their calculations whole', async (t) => {
  const app = await startMainApp(t);
  const long = message('assistant', 'Long answer. '.repeat(500), 2, { verifiedSims: [{ label: 'New ring', dps: 12 }], modelLabel: 'Build Coach', sources: [] });
  const chat = [message('user', 'Explain everything', 1), long];
  await saveMemory(app, 'Hero', { chatMessages: chat });
  await saveMemory(app, 'Hero', { chatMessages: [], chatArchive: chat, clearChatExplicit: true });
  assert.deepEqual((await app.invoke('pob:load-memory', 'Hero')).chatArchive, chat);
});

// ------------------------------------------------------------------------------------------------------------
// Files that cannot be read
// ------------------------------------------------------------------------------------------------------------
const HERO_MEMORY = {
  characterName: 'Hero', memorySchemaVersion: 2, chatMessages: [message('user', 'Question 1', 1), message('assistant', 'Answer 1', 2)],
  chatArchive: [message('user', 'Question 0', 0)], playstyle: { farmingGoal: 'bossing' }, coreProfile: { plannedGoal: 'Kill the Arbiter' },
};

test('RC16 a character memory that cannot be read is never replaced', async (t) => {
  const app = await startMainApp(t, { files: { 'builds/Hero.memory.json': HERO_MEMORY } });
  const file = buildFile(app, 'Hero.memory.json');
  const before = fs.readFileSync(file, 'utf8');
  const lock = lockFile(t, file);
  for (const patch of [
    { playstyle: { focusTick: 6 } },
    { chatMessages: [message('user', 'New', 9)] },
    { upsertLocalAgentMessage: { ...message('assistant', 'Late', 9), questionId: 'q1' } },
    { upsertFeatureAnswer: { feature: 'goalTriage', questionId: 'q2', answer: 'Late', answerRevision: 1 } },
  ]) await assert.rejects(async () => saveMemory(app, 'Hero', patch), /Hero\.memory\.json cannot be read right now/);
  await assert.rejects(async () => app.invoke('pob:load-memory', 'Hero'), 'The page must not take defaults for the saved goals');
  lock.unlock();
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'RC15 replaced it with empty defaults');

  lockFile(t, file, { times: 1 });
  const saved = await saveMemory(app, 'Hero', { playstyle: { focusTick: 6 } });
  assert.deepEqual(
    [saved.chatMessages.length, saved.chatArchive.length, saved.playstyle.farmingGoal, saved.playstyle.focusTick, saved.coreProfile.plannedGoal],
    [2, 1, 'bossing', 6, 'Kill the Arbiter'],
    'A virus scanner holds a file only for a moment',
  );
});

test('RC16 a saved build that cannot be read is never replaced', async (t) => {
  const build = savedBuild('Hero', { level: 92 });
  const app = await startMainApp(t, { files: { 'builds/Hero.json': build } });
  const file = buildFile(app, 'Hero.json');
  const before = fs.readFileSync(file, 'utf8');
  const lock = lockFile(t, file);
  const refused = app.pobBridge.saveBuild(savedBuild('Hero', { level: 93 }));
  assert.deepEqual([refused.ok, refused.stale], [false, undefined], 'RC15 saved over it');
  assert.match(refused.error, /^Hero\.json cannot be read right now, so nothing was changed\./);
  const patched = await app.invoke('pob:save-build', { characterName: 'Hero', _atomicPatch: { league: 'Standard' } });
  assert.match(patched.error, /cannot be read right now/, 'RC15 said that there is no saved build');
  lock.unlock();
  assert.equal(fs.readFileSync(file, 'utf8'), before);

  // The same at the start of the app, when files of older versions move to their own names.
  const old = buildFile(app, 'exile.json');
  fs.writeFileSync(old, JSON.stringify({ ...build, level: 60 }));
  const startLock = lockFile(t, file);
  const restarted = new app.pobBridge.constructor({ userDataDir: app.userData, winInput: {} });
  startLock.unlock();
  assert.equal(restarted.loadSavedBuild('Hero').level, 92);
  assert.equal(readJson(old).level, 60, 'It is moved at the next start');
});

test('RC16 a damaged file is copied before a new one takes its place', async (t) => {
  const app = await startMainApp(t, { files: { 'builds/Hero.memory.json': '{"characterName":"Hero","chatMess', 'builds/Hero.json': '{"characterName":"Hero","lev', 'builds/Mage.memory.json': '[]' } });
  await saveMemory(app, 'Hero', { playstyle: { focusTick: 6 } });
  await saveMemory(app, 'Mage', { playstyle: { focusTick: 3 } });
  assert.equal((await app.invoke('pob:save-build', savedBuild('Hero'))).ok, true);
  assert.equal((await app.invoke('pob:load-memory', 'Hero')).playstyle.focusTick, 6);
  const copies = fs.readdirSync(buildFile(app, '')).filter((f) => /\.damaged-\d+$/.test(f)).sort();
  assert.deepEqual(copies.map((f) => [f.replace(/\d+$/, ''), fs.readFileSync(buildFile(app, f), 'utf8')]), [
    ['Hero.json.damaged-', '{"characterName":"Hero","lev'],
    ['Hero.memory.json.damaged-', '{"characterName":"Hero","chatMess'],
    ['Mage.memory.json.damaged-', '[]'],
  ]);
  await saveMemory(app, 'Hero', { playstyle: { focusTick: 7 } });
  assert.equal(fs.readdirSync(buildFile(app, '')).filter((f) => /damaged|tmp/.test(f)).length, 3, 'Only once, and no half-written files');

  // A build that gets its character's name does not take a damaged memory along and delete it.
  const label = 'Stormweaver (Lvl 80)';
  await app.invoke('pob:save-build', { ...savedBuild('Alt'), characterName: label });
  const [labelFile] = fs.readdirSync(buildFile(app, '')).filter((f) => /^Stormweaver/.test(f));
  const damaged = buildFile(app, labelFile.replace('.json', '.memory.json'));
  fs.writeFileSync(damaged, '{"chat');
  assert.equal((await load(app, 'Alt')).characterName, 'Alt');
  assert.equal(fs.readFileSync(damaged, 'utf8'), '{"chat');
});

test('RC16 the app finds its way without a Documents folder', async (t) => {
  const app = await startMainApp(t);
  const electron = require('electron');
  t.mock.method(electron.app, 'getPath', () => { throw new Error('Failed to get \'documents\' path'); });
  app.pobBridge.setCustomDir('');
  assert.equal(app.pobBridge.getStatus('Hero').hasCurrentChar, false);
  assert.equal(await app.pobBridge._checkBuildsFolderForChanges(), false);
});

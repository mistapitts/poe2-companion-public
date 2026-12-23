'use strict';

// Guided import from Path of Building 2, saved builds, campaign data and the game log, with inputs that other tests
// leave out. The real main process runs with an isolated data folder; see helpers/main-app.js for what is replaced.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('./helpers/isolated-env');

const { startMainApp } = require('./helpers/main-app');
const { POB_READY, openPage, pobCode, pobXml, savedBuild } = require('./helpers/renderer-page');

/** The app with a saved level 92 Hero. The two timers of a guided import only run when the test says so. */
async function startWithHero(t, options = {}) {
  const app = await startMainApp(t, { files: { 'builds/Hero.json': savedBuild('Hero', { level: 92 }) }, ...options });
  const startTimer = globalThis.setInterval;
  const ticks = {};
  globalThis.setInterval = (fn, ms, ...args) => {
    if (ms !== 450 && ms !== 750) return startTimer(fn, ms, ...args);
    ticks[ms] = fn;
    return startTimer(() => {}, 1e6);
  };
  t.after(() => app.pobBridge.stopGuideSession());
  t.after(() => { globalThis.setInterval = startTimer; });
  return Object.assign(app, {
    ticks,
    imported: () => app.sentTo('overlay:pob-imported').map(({ build }) => [build.characterName, build.level, build.equipped.Helmet?.name]),
    lookAtWindow: async (answer, times = 1) => { app.helper.replies.POB_WINDOW = answer; for (let i = 0; i < times; i += 1) await ticks[450](); },
    copy: async (options2) => { app.clipboard.setText(pobCode(options2)); await ticks[750](); },
  });
}

test('RC16 a guide\'s code that is copied in the browser while PoB2 is open does not replace the player\'s build', async (t) => {
  const [inFront, behind] = ['10,10,900,700,1', '10,10,900,700,0'];
  const app = await startWithHero(t);
  await app.pobBridge.startGuideSession('Hero');
  await app.lookAtWindow(inFront);
  await app.lookAtWindow(behind, 10);
  await app.copy({ level: 95, helmet: 'Guide Crown' });
  assert.deepEqual(app.imported(), [], 'Same class, higher level and no hash: nothing else gives it away');
  assert.doesNotMatch(app.pobBridge.statusMessage, /outside Path of Building/, 'The button that the message names is on the last step');
  app.pobBridge.stepIndex = app.pobBridge.steps.length - 1;
  await app.copy({ level: 96, helmet: 'Guide Crown' });
  assert.deepEqual(app.imported(), []);
  assert.match(app.pobBridge.statusMessage, /copied outside Path of Building, so it was not imported\. To use it, click "Import Copied Build"/);
  // Another program may also write the player's older code once more.
  await app.copy({ level: 95, helmet: 'Guide Crown' });
  await app.lookAtWindow(inFront);
  await app.ticks[750]();
  assert.deepEqual(app.imported(), []);

  // Copy in PoB2 counts, also when it is the click that brings PoB2 to the front again ...
  await app.lookAtWindow(behind, 10);
  app.helper.replies.POB_WINDOW = inFront;
  await app.copy({ name: 'Hero', level: 93, helmet: 'New Crown' });
  assert.deepEqual(app.imported(), [['Hero', 93, 'New Crown']]);
  // ... and when the player is back in the game before the app has noticed the copy.
  for (const left of [behind, 'minimized']) {
    await app.pobBridge.startGuideSession('Hero');
    await app.lookAtWindow(inFront);
    await app.lookAtWindow(left, 2);
    await app.copy({ name: 'Hero', level: 94, helmet: `Crown ${left}` });
  }
  assert.deepEqual(app.imported().slice(1), [['Hero', 94, `Crown ${behind}`], ['Hero', 94, 'Crown minimized']]);
});

test('RC16 the button answers the question of a guided import that is on screen, and no other', async (t) => {
  const app = await startWithHero(t);
  const click = () => app.pobBridge.importFromClipboardNow({ manualTrigger: true });
  await app.pobBridge.startGuideSession('Hero');
  await app.sleep(50); // The times of files lag up to 16 ms behind the clock.
  fs.writeFileSync(path.join(app.pobBuilds, 'Hero.xml'), pobXml({ name: 'Hero', level: 71 }));
  await app.ticks[750]();
  assert.match(app.pobBridge.statusMessage, /only level 71.*click "Import Copied Build"/);
  app.clipboard.setText('something from a web page');
  await app.ticks[750]();
  await app.sleep(1050);
  await click();
  assert.deepEqual(app.imported(), [['Hero', 71, 'Old Crown']], 'What else was copied meanwhile does not matter');

  await app.pobBridge.startGuideSession('Hero');
  await app.copy({ name: 'Hero', level: 60 });
  app.send('pob-guide:prev-step');
  app.send('pob-guide:next-step');
  await app.sleep(1050);
  await click();
  assert.equal(app.imported().length, 1, 'Nobody can see the question any more');
  assert.match(app.pobBridge.statusMessage, /only level 60/);
  await app.sleep(1050);
  await click();
  assert.deepEqual(app.imported()[1], ['Hero', 60, 'Old Crown']);
});

test('RC16 a build or chat file that another program holds while it is saved is saved a moment later, or the player is told why not', async (t) => {
  const app = await startWithHero(t);
  const rename = fs.renameSync;
  let refusals = 2;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (/Hero(\.memory)?\.json$/.test(to) && refusals > 0) {
      refusals -= 1;
      throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`), { code: 'EPERM' });
    }
    return rename(from, to);
  });
  await app.pobBridge.startGuideSession('Hero');
  await app.copy({ name: 'Hero', level: 93 });
  assert.deepEqual(app.imported().map(([, level]) => level), [93]);
  refusals = 2;
  await app.invoke('pob:save-memory', { characterName: 'Hero', patch: { playstyle: { focusTick: 6 } } });
  assert.equal((await app.invoke('pob:load-memory', 'Hero')).playstyle.focusTick, 6);

  refusals = Infinity;
  await app.pobBridge.startGuideSession('Hero');
  await app.copy({ name: 'Hero', level: 94 });
  assert.equal(app.pobBridge.statusMessage, 'This build was not imported. Hero.json cannot be changed right now. Another program may be using it. Try again in a moment.');
  assert.deepEqual(fs.readdirSync(path.join(app.userData, 'builds')).sort(), ['Hero.json', 'Hero.memory.json'], 'No half-written files');
  refusals = 0;
  await app.pobBridge.importFromClipboardNow({ manualTrigger: true });
  assert.deepEqual(app.imported().map(([, level]) => level), [93, 94]);
});

test('RC16 an agent\'s answer to a character that got its real name later is not lost while the build file is held', async (t) => {
  const label = 'Stormweaver (Lvl 80)';
  const app = await startMainApp(t, { files: { 'builds/old.json': { ...savedBuild('Hero'), characterName: label, pobCharacterHash: undefined } } });
  assert.equal((await app.invoke('pob:load-build', 'Hero')).build.characterName, 'Hero');
  const read = fs.readFileSync;
  let refusals = 1;
  t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (/[\\/]Hero\.json$/.test(String(file)) && refusals > 0) {
      refusals -= 1;
      throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    }
    return read(file, ...args);
  });
  const deliver = async (questionId) => app.invoke('pob:save-memory', { characterName: label, patch: { upsertLocalAgentMessage: { role: 'assistant', text: `Answer to ${questionId}`, questionId, at: '2026-12-22T10:05:00.000Z', answeredAt: '2026-12-22T10:05:00.000Z', source: 'coach' } } });
  assert.equal((await deliver('q1')).characterName, 'Hero');
  refusals = Infinity;
  await assert.rejects(deliver('q2'), /Hero\.json cannot be read right now/, 'It is delivered again later');
  refusals = 0;
  assert.deepEqual((await deliver('q2')).chatMessages.map((m) => m.text), ['Answer to q1', 'Answer to q2']);
  assert.deepEqual(fs.readdirSync(path.join(app.userData, 'builds')).sort(), ['Hero.json', 'Hero.memory.json'], 'No file that nobody reads');
});

test('RC16 a unique that v1.3.26 had noted without its modifiers in words is recognised in the PoB2 build', async (t) => {
  const rawXml = pobXml({ name: 'Hero' }).replace('+50 to maximum Life', '+50 to maximum Life\nHas no Rune Sockets');
  const helmetAfterUpdate = async (life) => {
    const noted = { slot: 'Helmet', rarity: 'Unique', name: 'Old Crown', baseType: 'Old Crown', itemLevel: 70, quality: 0, mods: [`+${life}(40-99) to maximum Life`], openSlots: 5, runes: [], corrupted: false };
    const app = await startMainApp(t, { files: { 'builds/Hero.json': { ...savedBuild('Hero'), rawXml, parserVersion: undefined, equipped: { Helmet: noted } } } });
    const { build } = await app.invoke('pob:load-build', 'Hero');
    return [build.equipped.Helmet.baseType, build.equipped.Helmet.mods.filter((line) => /\w/.test(line)), build.quickSwapPendingReimport];
  };
  assert.deepEqual(await helmetAfterUpdate(50), ['Iron Crown', ['+50 to maximum Life', 'Has no Rune Sockets'], false], 'Nothing to import again');
  assert.deepEqual(await helmetAfterUpdate(90), ['Old Crown', ['+90(40-99) to maximum Life'], true], 'An upgrade stays');
});

test('RC16 a PoB2 download that loses its connection says so in plain words', async (t) => {
  const app = await startMainApp(t);
  const temp = path.join(app.dir, 'temp');
  fs.mkdirSync(temp);
  const { TEMP, TMP } = process.env;
  Object.assign(process.env, { TEMP: temp, TMP: temp });
  t.after(() => Object.assign(process.env, { TEMP, TMP }));
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (/api\.github\.com/.test(url)) throw new TypeError('fetch failed');
    const chunks = [Buffer.concat([Buffer.from('MZ'), Buffer.alloc(100_000)])];
    const body = new ReadableStream({ pull: (controller) => { if (chunks.length) controller.enqueue(chunks.pop()); else controller.error(new TypeError('terminated')); } });
    return Object.defineProperty(new Response(body), 'url', { value: 'https://release-assets.githubusercontent.com/setup.exe' });
  });
  // helpers/main-app.js switches installing off, so this is the real method behind it.
  const result = await Object.getPrototypeOf(Object.getPrototypeOf(app.pobBridge)).installAndLaunch.call(app.pobBridge, 'Hero');
  assert.deepEqual(result, { ok: false, error: 'The download failed. Check your internet connection and try again.' });
  assert.equal(app.sentTo('overlay:pob-install-progress').at(-1).message, `Install error: ${result.error}`);
  assert.deepEqual(fs.readdirSync(temp).filter((f) => /Setup/.test(f)), []);
});

test('RC16 the place of Client.txt can also be entered with the quotes of "Copy as path", or as the program of the game', async (t) => {
  const app = await startMainApp(t);
  const { findClientLogPath } = require('../overlay/client-log');
  const game = path.join(app.dir, 'Path of Exile 2');
  const log = path.join(game, 'logs', 'Client.txt');
  const program = path.join(game, 'PathOfExileSteam.exe');
  fs.mkdirSync(path.dirname(log), { recursive: true });
  for (const file of [log, program]) fs.writeFileSync(file, 'text');
  for (const entered of [log, `"${log}"`, `"${game}"`, program, `"${program}"`]) assert.equal(findClientLogPath(entered, '', []), log, entered);
  for (const entered of ['', '""', path.join(app.dir, 'elsewhere', 'other.exe')]) assert.equal(findClientLogPath(entered, '', []), null, entered);
});

test('RC16 a player who is at Plunder\'s Point is not sent back for the map pieces that lead there', async (t) => {
  const visited = (...visitedZones) => ({ characterProgress: { default: { visitedZones, checkedRewards: [] } } });
  const nextStep = async (config) => {
    const page = await openPage(t, { answers: POB_READY, config: { pobLabAutoMode: 'manual', ...config } });
    await page.receive('overlay:open-drawer', { tab: 'guide' });
    await page.click('.guide-subtab-btn[data-guide-sub="verisium"]');
    return page.text('guide-accordion').match(/Next Step to Unlock:\W*(Isle of Kin|Plunder's Point)/)?.[1];
  };
  assert.equal(await nextStep(visited('Isle of Kin')), 'Isle of Kin');
  assert.equal(await nextStep(visited('Isle of Kin', "Plunder's Point")), "Plunder's Point");
  assert.equal(await nextStep({ verisiumProgress: { v_a4_vault: { status: 'nearby' } } }), "Plunder's Point");
  assert.equal(await nextStep({ verisiumProgress: { v_a4_vault: { status: 'manual_off' } } }), 'Isle of Kin');
  assert.equal(await nextStep({ verisiumProgress: { v_a4_vault: { status: 'auto' } } }), undefined);
});

test('RC16 the Zone Guide does not say "NOT FOUND YET" in Kingsmarch and on the islands once the Verisium Anvil is unlocked', async (t) => {
  const says = async (zone, verisiumProgress) => {
    const page = await openPage(t, { answers: POB_READY, config: { pobLabAutoMode: 'manual', verisiumProgress } });
    await page.receive('overlay:zone-changed', { zone, initial: false, inSafeZone: false });
    return page.text('zone-widget-body').match(/NOT FOUND YET|Verisium Unlocked Here/)?.[0];
  };
  const unlocked = { v_a4_vault: { status: 'auto' } };
  for (const zone of ['Kingsmarch', 'Isle of Kin', "Plunder's Point"]) {
    assert.equal(await says(zone, {}), 'NOT FOUND YET', zone);
    assert.equal(await says(zone, unlocked), 'Verisium Unlocked Here', zone);
  }
  assert.equal(await says('Isle of Kin', { ...unlocked, v_a4_isle_of_kin: { status: 'manual_off' } }), 'NOT FOUND YET', 'What the player took off by hand stays off');
});

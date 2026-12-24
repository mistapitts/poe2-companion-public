'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
require('./helpers/isolated-env');
const { startMainApp } = require('./helpers/main-app');
const { enter, logLine, login, logText, levelUp, openPage, openHero, savedBuild, pobCode } = require('./helpers/renderer-page');
const logs = async (page, ...lines) => {
  fs.appendFileSync(page.app.logWatcher.filePath, logText(...lines));
  await page.app.logWatcher.refreshNow();
  await page.idle();
};
const playing = (zone = 'Clearfell') => logText(login(), enter(zone), levelUp('Hero', 44));
const gap = logText(logLine('Loading area')).repeat(11000);
const scope = 'conquerors_of_wraeclast|';
const tick = (page, checked = true, rewardId = 'a1_crowbell_sp') => page.evaluate(
  'patchCharProgressAtomic(getManualCharKey(), ' + JSON.stringify({ manualToggle: { rewardId, checked } }) + ')');
const rune = (page) => page.evaluate("toggleVerisiumEntryAtomic('v_ar_blades', true)");
const guide = async (page, sub = 'verisium') => {
  await page.receive('overlay:open-drawer', { tab: 'guide' });
  await page.click('.guide-subtab-btn[data-guide-sub="' + sub + '"]');
};
const pin = (page) => page.evaluate('getActiveCharProgress().manualStepOrder');
const next = (page) => page.evaluate('nudgeQuestStep(1)');

test('RC22 malformed UTF-8 never shifts the login or drops later whispers and rewards', async (t) => {
  const clientLog = Buffer.concat([Buffer.from(logText(logLine('Loading'.repeat(70)), login(), enter('Hunting Grounds'))), Buffer.from([0xff, 10])]);
  const app = await startMainApp(t, { clientLog });
  const watcher = app.logWatcher;
  const events = [];
  for (const event of ['character-reset', 'whisper', 'quest-progress']) watcher.on(event, () => events.push(event));
  assert.equal(watcher.completeOffset, clientLog.length);
  for (const message of ['@From Buyer: hi', ': You have received 2 Passive Skill Points.', '@From Buyer: thanks']) {
    fs.appendFileSync(app.logPath, logText(logLine(message)));
    await watcher.refreshNow();
  }
  assert.deepEqual(events, ['whisper', 'quest-progress', 'whisper']);
});

test('RC22 one login spans connection messages, restarts and RC20 offset-only queues', async (t) => {
  const [start, connected] = login();
  const page = await openPage(t, { clientLog: logText(start) });
  await rune(page);
  const session = page.app.readConfig().guideSession;
  await logs(page, connected, enter('Clearfell'));
  assert.equal(page.app.readConfig().guideSession, session);
  await tick(page);
  const cfg = page.app.readConfig();
  cfg.guideSession = cfg.guideEdits.session = [...session.split('/').slice(0, 3), Buffer.byteLength(logText(start, connected))].join('/');
  const upgraded = await openPage(t, { config: cfg });
  assert.equal(upgraded.app.readConfig().guideSession, session);
  await logs(upgraded, levelUp('Hero', 45));
  const saved = upgraded.app.readConfig();
  assert.deepEqual(saved.characterProgress.hero.checkedRewards, ['a1_crowbell_sp']);
  assert.equal(saved.verisiumProgressByScope[scope + 'hero'].v_ar_blades.status, 'manual');
});

test('RC22 startup lock emits one reset and edits wait for the recovered character', async (t) => {
  const prior = await openPage(t, { clientLog: playing() });
  const cfg = prior.app.readConfig();
  const open = fs.openSync;
  let busy = true;
  t.mock.method(fs, 'openSync', (file, ...args) => {
    if (file === prior.app.logPath && busy) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return open(file, ...args);
  });
  const page = await openPage(t, { config: cfg });
  const watcher = page.app.logWatcher;
  let repeats = 0;
  watcher.on('character-reset', () => repeats++);
  for (let i = 0; i < 4; i++) await watcher.refreshNow();
  assert.equal(repeats, 0);
  assert.equal(page.app.readConfig().guideSession, cfg.guideSession);
  await tick(page);
  assert.ok(!page.app.readConfig().characterProgress.hero?.checkedRewards?.length);
  busy = false;
  await logs(page, login(), enter('Clearfell'), levelUp('Next', 4));
  assert.deepEqual(page.app.readConfig().characterProgress.next.checkedRewards, ['a1_crowbell_sp']);
});

test('RC22 delayed second Next cannot replay the already claimed first click', async (t) => {
  const page = await openPage(t, { clientLog: playing(), config: { characterProgress: { hero: { manualStepOrder: 5, questProgressOrder: 5 } } } });
  await logs(page, login(), enter('The Red Vale'));
  await next(page);
  const held = page.hold('overlay:save-client-config');
  const save = next(page);
  await logs(page, levelUp('Hero', 45));
  assert.equal(page.app.readConfig().characterProgress.hero.manualStepOrder, 6);
  await held[0].go();
  await save;
  assert.equal(page.app.readConfig().characterProgress.hero.manualStepOrder, 7);
});

test('RC22 travel after the last click clears the earlier pin after the dwell timer', async (t) => {
  const page = await openPage(t, { clientLog: playing('The Red Vale') });
  await logs(page, login(), enter('The Red Vale'));
  await next(page);
  await logs(page, enter('Ogham Farmlands'));
  await page.advance(31000);
  await logs(page, levelUp('Hero', 45));
  await logs(page, enter('Clearfell Encampment'));
  const progress = page.app.readConfig().characterProgress.hero;
  assert.equal(progress.questProgressOrder, 10);
  assert.equal(progress.manualStepOrder, null);
});

test('RC22 later checkbox edits do not revise a pending Next past Blighted Crypt', async (t) => {
  const page = await openPage(t, { clientLog: playing('The Hallowed Tombs'), config: {
    characterProgress: { hero: { visitedZones: ['Blighted Crypt'], questProgressOrder: 42 } },
  } });
  await logs(page, login(), enter('The Hallowed Tombs'));
  await tick(page, true, 'a5_blighted_spirit');
  await next(page);
  assert.equal(pin(page), 43);
  await tick(page, false, 'a5_blighted_spirit');
  await logs(page, levelUp('Hero', 45));
  assert.equal(page.app.readConfig().characterProgress.hero.manualStepOrder, 43);
});

test('RC22 party correction moves new reward checks, Verisium unticks and Back with the original choices', async (t) => {
  const page = await openPage(t, { clientLog: playing(), config: {
    characterProgress: { hero: { manualStepOrder: 10, questProgressOrder: 10 }, friend: { manualStepOrder: 5, questProgressOrder: 5 } },
  } });
  await logs(page, login(), enter('Clearfell'));
  await rune(page);
  await tick(page);
  await next(page);
  await logs(page, levelUp('Friend', 40));
  await tick(page, true, 'a1_beira_coldres');
  await page.evaluate("toggleVerisiumEntryAtomic('v_ar_blades', false)");
  await page.evaluate('nudgeQuestStep(-1)');
  await logs(page, logLine(': Friend has left the area.'));
  await logs(page, levelUp('Hero', 45));
  const cfg = page.app.readConfig();
  assert.equal(cfg.characterProgress.hero.manualStepOrder, 10);
  assert.equal(cfg.characterProgress.friend.manualStepOrder, 5);
  assert.ok(cfg.characterProgress.hero.checkedRewards.includes('a1_beira_coldres'));
  assert.ok(!cfg.characterProgress.friend.checkedRewards.includes('a1_beira_coldres'));
  assert.equal(cfg.verisiumProgressByScope[scope + 'hero'].v_ar_blades.status, 'manual_off');
  assert.ok(!cfg.verisiumProgressByScope[scope + 'friend']?.v_ar_blades);
});

test('RC22 same-character rotation with no recent zone clears the previous directions', async (t) => {
  const page = await openPage(t, { clientLog: playing() });
  assert.equal(page.evaluate('state.currentZone'), 'Clearfell');
  fs.renameSync(page.app.logPath, page.app.logPath + '.old');
  fs.writeFileSync(page.app.logPath, logText(login(), enter('Ogham Farmlands')) + gap + logText(levelUp('Hero', 45)));
  await page.app.logWatcher.refreshNow();
  await page.idle();
  assert.ok(!page.evaluate('state.currentZone'));
});

test('RC22 log scans count matching manual and verified finds and respect manual exclusions', async (t) => {
  const entries = { v_ar_blades: { status: 'manual' }, v_a4_vault: { status: 'verified' }, v_a1_hunting_grounds: { status: 'manual_off' } };
  const page = await openPage(t, { clientLog: playing(), config: { verisiumProgressByScope: { [scope + 'hero']: entries } } });
  await guide(page);
  page.answer('verisium:scan-log', { ok: true, detected: Object.fromEntries(Object.keys(entries).map((id) => [id, { status: 'auto' }])) });
  await page.click('verisium-scan-log-btn');
  assert.match(JSON.stringify(page.toasts), /Confirmed 2 Runestones/);
});

test('RC22 offline checks supersede older manual exclusions on first build import', async (t) => {
  const page = await openPage(t, { config: { verisiumProgressByScope: { [scope + 'hero']: {
    v_ar_blades: { status: 'manual_off', updatedAt: '2020-01-01T00:00:00Z' },
  } } } });
  await rune(page);
  await page.receive('overlay:open-drawer', { tab: 'build' });
  await page.click('build-paste-toggle-btn');
  page.app.pobBridge.saveBuild(savedBuild('Hero'));
  await page.type('build-paste-input', pobCode({ name: 'Hero' }));
  await page.click('build-paste-import-btn');
  assert.equal(page.app.readConfig().verisiumProgressByScope[scope + 'hero'].v_ar_blades.status, 'manual');
});

test('RC22 silent registration failure and a source launch keep the installed Auto-Start retry', async (t) => {
  const app = await startMainApp(t);
  app.electronApp.getLoginItemSettings = () => ({ openAtLogin: false });
  await app.invoke('overlay:save-client-config', { autoStartWithPoe2: true });
  if (process.platform !== 'win32') return;
  assert.equal(app.readConfig().autoStartPending, true);
  const source = await startMainApp(t, { config: app.readConfig(), packaged: false });
  assert.equal(source.loginSettings.length, 0);
  assert.equal(source.readConfig().autoStartPending, true);
  const installed = await startMainApp(t, { config: source.readConfig() });
  assert.equal(installed.loginSettings.length, 1);
  assert.equal(installed.readConfig().autoStartPending, false);
});

test('RC22 a delayed connection test cannot report success beside another URL', async (t) => {
  const page = await openPage(t);
  const pending = page.hold('POST /api/providers/test');
  page.evaluate("$('ai-provider-select').value = 'ollama'; $('ai-ollama-url').value = 'http://localhost:1111'; $('ai-test-btn').click()");
  await page.idle();
  page.evaluate("$('ai-ollama-url').value = 'http://localhost:2222'");
  await pending[0].answer({ provider: 'ollama', model: 'local', reply: 'OK' });
  assert.doesNotMatch(page.text('ai-setup-status'), /Connected|Testing/);
});

test('RC22 an in-flight export cannot report a previous selection beside a different support', async (t) => {
  const lab = { ok: true, socketGroupIndex: 1, nextPassives: [], respecWins: [], ascendancyOrder: [], anointments: [], statWeights: [], jewelPriority: [],
    scenarios: { bossing: { life: 1000, combinedDps: 100 } },
    supportGems: { mainSkill: 'Spark', socketGroupIndex: 1, currentSupports: [],
      availableNow: ['Rapid Casting II', 'Controlled Destruction'].map((name) => ({ name, tier: 2, dpsDeltaPct: 12 })) } };
  const page = await openHero(t, { subTab: 'lab', answers: { 'pob:engine-load': { ok: true }, 'pob:engine-lab-report': lab,
    'pob:export-build-planner': { ok: true, fileName: 'Hero.build', counts: {}, skippedSupportDetails: [{ name: 'Rapid Casting II', reason: 'Already present.' }] } } });
  await page.click('build-lab-refresh-btn');
  const choose = async (index, checked = true) => {
    const box = page.all('.export-select-chk').filter((el) => el.dataset.expKind === 'supports')[index];
    box.checked = checked;
    box.dispatch('change');
    await page.idle();
  };
  await choose(0);
  await page.click('#build-sub-lab .build-export-open-btn');
  const pending = page.hold('pob:export-build-planner');
  await page.click('build-exp-save-btn');
  await choose(0, false);
  await choose(1);
  await pending[0].go();
  assert.match(page.text('build-export-drawer'), /Controlled Destruction/);
  assert.doesNotMatch(page.text('build-exp-status'), /Saved Hero.build/);
  assert.doesNotMatch(page.text('build-exp-skipped'), /Rapid Casting II|Already present/);
});

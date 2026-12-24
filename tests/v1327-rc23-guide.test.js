'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
require('./helpers/isolated-env');
const { startMainApp } = require('./helpers/main-app');
const { enter, logLine, login, logText, levelUp, openPage, openHero } = require('./helpers/renderer-page');

const playing = logText(login(), enter('The Red Vale'), levelUp('Hero', 44));
async function refresh(page, ...lines) {
  if (lines.length) fs.appendFileSync(page.app.logWatcher.filePath || page.app.logPath, logText(...lines));
  await page.app.logWatcher._poll();
  await page.idle();
}
const next = (page) => page.evaluate('nudgeQuestStep(1)');
const tick = (page, rewardId = 'a1_crowbell_sp') => page.evaluate('patchCharProgressAtomic(getManualCharKey(), '
  + JSON.stringify({ manualToggle: { rewardId, checked: true } }) + ')');

test('RC23 forward travel survives a return visit, Hideout, and delayed Next IPC', async (t) => {
  for (const [zone, delay] of [['The Red Vale', false], ['Felled Hideout', false], ['The Red Vale', true]]) {
    const page = await openPage(t, { clientLog: playing, config: { characterProgress: { hero: { questProgressOrder: 5, manualStepOrder: 5 } } } });
    await refresh(page, login(), enter(zone));
    const held = delay && page.hold('overlay:save-client-config');
    const click = next(page);
    if (!delay) await click;
    await refresh(page, enter('Ogham Farmlands'));
    await page.advance(31000);
    await refresh(page, enter(zone), levelUp('Hero', 45));
    if (delay) {
      await held[0].go();
      await click;
    }
    await refresh(page, enter('Clearfell Encampment'));
    const saved = page.app.readConfig().characterProgress.hero;
    assert.deepEqual([saved.questProgressOrder, saved.manualStepOrder], [10, null], zone + ' delayed=' + delay);
  }
});

test('RC23 a deliberate click after backtracking does not replay earlier forward travel', async (t) => {
  const page = await openPage(t, { clientLog: playing });
  await refresh(page, login(), enter('The Red Vale'));
  await refresh(page, enter('Ogham Farmlands'), enter('The Red Vale'));
  await next(page);
  await refresh(page, levelUp('Hero', 45));
  assert.equal(page.app.readConfig().characterProgress.hero.manualStepOrder, 6);
});

test('RC23 a new login after a startup lock discards prior reward snapshots inside surviving clicks', async (t) => {
  const prior = await openPage(t, { clientLog: playing, config: {
    characterProgress: { next: { visitedZones: ['Blighted Crypt'], questProgressOrder: 42 } },
  } });
  await refresh(prior, login(), enter('The Hallowed Tombs'));
  await tick(prior, 'a5_blighted_spirit');
  const open = fs.openSync;
  let busy = true;
  t.mock.method(fs, 'openSync', (file, ...args) => {
    if (file === prior.app.logPath && busy) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return open(file, ...args);
  });
  const page = await openPage(t, { config: prior.app.readConfig() });
  await next(page);
  busy = false;
  await refresh(page, login(), enter('The Hallowed Tombs'), levelUp('Next', 70));
  const progress = page.app.readConfig().characterProgress.next;
  assert.ok(!progress.checkedRewards?.includes('a5_blighted_spirit'));
  assert.equal(progress.manualStepOrder, 42.5);
});

test('RC23 rotation clears old directions immediately, including through the next level-up', async (t) => {
  const page = await openPage(t, { clientLog: playing });
  assert.equal(page.evaluate('state.currentZone'), 'The Red Vale');
  fs.renameSync(page.app.logPath, page.app.logPath + '.old');
  fs.writeFileSync(page.app.logPath, logText(logLine('Loading area')));
  await refresh(page);
  assert.ok(!page.evaluate('state.currentZone || state.currentZoneGuide'));
  await refresh(page, levelUp('Hero', 45));
  assert.ok(!page.evaluate('state.currentZone || state.currentZoneGuide'));
});

test('RC23 a missing log queues manual checks until the recovered log names the character', async (t) => {
  const page = await openPage(t, { clientLog: playing });
  fs.renameSync(page.app.logPath, page.app.logPath + '.old');
  await refresh(page);
  assert.ok(page.evaluate('pendingLogin()'));
  await tick(page);
  assert.ok(!page.app.readConfig().characterProgress.hero?.checkedRewards?.length);
  await refresh(page, login(), enter('Clearfell'), levelUp('Next', 10));
  assert.deepEqual(page.app.readConfig().characterProgress.next.checkedRewards, ['a1_crowbell_sp']);
});

test('RC23 Windows keeps registration pending when disabled and retries a missing entry', async (t) => {
  if (process.platform !== 'win32') return;
  const app = await startMainApp(t);
  app.electronApp.getLoginItemSettings = (command) => ({ openAtLogin: true,
    launchItems: [{ ...command, args: [], enabled: false }, { path: 'other.exe', args: [], enabled: true }] });
  await app.invoke('overlay:save-client-config', { autoStartWithPoe2: true });
  assert.equal(app.readConfig().autoStartPending, true);
  const retry = await startMainApp(t, { config: app.readConfig() });
  assert.equal(retry.loginSettings.length, 1);
  assert.equal(retry.readConfig().autoStartPending, false);
});

test('RC23 changing the Ollama URL clears edited model choices, and a key edit invalidates a pending test', async (t) => {
  const page = await openPage(t, { settings: { aiMode: 'api', aiProvider: 'ollama', ollamaBaseUrl: 'http://localhost:1111' },
    answers: { 'POST /api/providers/models': { models: [{ id: 'old-only' }] } } });
  await page.receive('overlay:open-drawer', { tab: 'aiSetup' });
  await page.choose('ai-model-select', 'old-only');
  await page.type('ai-ollama-url', 'http://localhost:2222');
  assert.equal(page.el('ai-model-select').options.length, 0);
  page.answer('POST /api/providers/models', { models: [{ id: 'fresh' }] });
  await page.click('ai-fetch-models-btn');
  assert.equal(page.el('ai-model-select').value, 'fresh');
  await page.click('ai-save-btn');
  assert.equal(page.sent('POST /api/settings').at(-1).aiModel, 'fresh');
  await page.choose('ai-provider-select', 'openrouter');
  await page.type('ai-api-key-input', 'fixture-a');
  const held = page.hold('POST /api/providers/test');
  await page.click('ai-test-btn');
  await page.type('ai-api-key-input', 'fixture-b');
  await held[0].answer({ provider: 'openrouter', model: 'test', reply: 'OK' });
  assert.doesNotMatch(page.text('ai-setup-status'), /Connected|Testing/);
});

test('RC23 changing Planner destination during save clears the earlier receipt and skipped rows', async (t) => {
  const files = ['First.build', 'Second.build'].map((fileName) => ({ fileName, displayName: fileName }));
  const lab = { ok: true, socketGroupIndex: 1, nextPassives: [], respecWins: [], ascendancyOrder: [], anointments: [], statWeights: [], jewelPriority: [],
    supportGems: { mainSkill: 'Spark', socketGroupIndex: 1, currentSupports: [], availableNow: [] } };
  const page = await openHero(t, { subTab: 'lab', answers: { 'pob:engine-load': { ok: true }, 'pob:engine-lab-report': lab,
    'pob:list-build-planner-files': { files } } });
  await page.click('build-lab-refresh-btn');
  await page.click('#build-sub-lab .build-export-open-btn');
  await page.click('input[name="build-exp-mode"][value="merge"]');
  await page.choose('build-exp-existing-select', 'First.build');
  const held = page.hold('pob:export-build-planner');
  await page.click('build-exp-save-btn');
  assert.equal(page.sent('pob:export-build-planner').at(-1).targetFileName, 'First.build');
  await page.choose('build-exp-existing-select', 'Second.build');
  await held[0].answer({ ok: true, fileName: 'First.build', counts: {}, skippedSupportDetails: [{ name: 'Pierce', reason: 'Already present.' }] });
  assert.doesNotMatch(page.text('build-exp-status'), /First.build|Generating/);
  assert.ok(!page.visible('build-exp-skipped'));
});

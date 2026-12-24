'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
require('./helpers/isolated-env');
const { startMainApp } = require('./helpers/main-app');
const { enter, login, logText, levelUp, openPage } = require('./helpers/renderer-page');

const playing = logText(login(), enter('The Red Vale'), levelUp('Hero', 44));
async function refresh(page, ...lines) {
  if (lines.length) fs.appendFileSync(page.app.logWatcher.filePath || page.app.logPath, logText(...lines));
  await page.app.logWatcher._poll();
  await page.idle();
}
const next = (page) => page.evaluate('nudgeQuestStep(1)');
const tick = (page, rewardId = 'a1_crowbell_sp') => page.evaluate('patchCharProgressAtomic(getManualCharKey(), '
  + JSON.stringify({ manualToggle: { rewardId, checked: true } }) + ')');

const progress = (page) => page.app.readConfig().characterProgress.hero;
const configAt = (questProgressOrder) => ({ characterProgress: { hero: { questProgressOrder } } });
const view = (page) => page.evaluate('window.POE2_GUIDE.resolveSmartZoneView({ guide: state.currentZoneGuide, '
  + 'allZones: state.allCampaignZones, charProgress: getActiveCharProgress() }).activeCampaignStep?.name');

test('RC24 missing log at startup keeps checks visible across restart and remaps an in-flight save once', async (t) => {
  const prior = await openPage(t, { clientLog: playing });
  const file = prior.app.logPath;
  fs.renameSync(file, file + '.old');
  const page = await openPage(t, { config: prior.app.readConfig() });
  assert.ok(page.evaluate('pendingLogin()'));
  await tick(page);
  const restart = await openPage(t, { config: page.app.readConfig() });
  assert.ok(restart.evaluate('getActiveCharProgress().checkedRewards.includes("a1_crowbell_sp")'));
  const held = restart.hold('overlay:save-client-config');
  const delayed = tick(restart, 'a1_beira_coldres');
  fs.writeFileSync(file, logText(login(), enter('Clearfell'), levelUp('Next', 10)));
  await refresh(restart);
  await held[0].go();
  await delayed;
  assert.ok(!progress(restart)?.checkedRewards?.length);
  assert.deepEqual(restart.app.readConfig().characterProgress.next.checkedRewards.sort(), ['a1_beira_coldres', 'a1_crowbell_sp']);
});

test('RC24 an EBUSY read suspends character attribution and character select clears the HUD', async (t) => {
  const page = await openPage(t, { clientLog: playing });
  const open = fs.promises.open;
  let locked = true;
  t.mock.method(fs.promises, 'open', async (file, ...args) => {
    if (locked && file === page.app.logPath) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
    return open(file, ...args);
  });
  await refresh(page);
  assert.ok(page.evaluate('pendingLogin()'));
  await tick(page);
  locked = false;
  await refresh(page, login(), enter('Clearfell'), levelUp('Next', 10));
  assert.ok(!progress(page)?.checkedRewards?.length);
  assert.deepEqual(page.app.readConfig().characterProgress.next.checkedRewards, ['a1_crowbell_sp']);
  await refresh(page, login());
  assert.ok(!page.evaluate('state.currentZone || state.currentZoneGuide'));
  assert.doesNotMatch(page.text('zone-widget-name'), /Clearfell/);
});

test('RC24 branch clicks retain the campaign position before and after identification', async (t) => {
  for (const [start, zone, steps] of [[15.2, 'Mastodon Badlands', ['The Bone Pits', 'Keth', 'The Lost City', 'Buried Shrines']],
    [29, 'Isle of Kin', ['Volcanic Warrens']]]) {
    const page = await openPage(t, { clientLog: playing, config: configAt(start) });
    await refresh(page, login(), enter(zone));
    for (const step of steps) {
      await next(page);
      assert.equal(view(page), step);
    }
    await refresh(page, levelUp('Hero', 45));
    assert.equal(view(page), steps.at(-1));
  }
});

test('RC24 a town trip preserves forward travel and confirmation cannot restart a cancelled Back timer', async (t) => {
  for (const back of [false, true]) {
    const page = await openPage(t, { clientLog: playing, config: configAt(5) });
    await refresh(page, login(), enter('The Grim Tangle'));
    await refresh(page, enter('Cemetery of the Eternals'));
    if (back) await page.evaluate('nudgeQuestStep(-1)');
    else await refresh(page, enter('Clearfell Encampment'));
    const expected = back ? 6 : 7;
    assert.equal(page.evaluate('getActiveCharProgress().questProgressOrder'), expected);
    await refresh(page, levelUp('Hero', 45));
    await page.advance(31000);
    assert.equal(progress(page).questProgressOrder, expected);
    if (back) assert.equal(progress(page).manualStepOrder, 6);
  }
});

test('RC24 forward travel between clicks advances the next starting step', async (t) => {
  const page = await openPage(t, { clientLog: playing, config: configAt(5) });
  await refresh(page, login(), enter('The Red Vale'));
  await next(page);
  await refresh(page, enter('Ogham Farmlands'));
  await page.advance(31000);
  await refresh(page, enter('The Red Vale'));
  await next(page);
  assert.equal(page.evaluate('getActiveCharProgress().manualStepOrder'), 11);
  await refresh(page, levelUp('Hero', 45));
  assert.equal(progress(page).manualStepOrder, 11);
});

test('RC24 a delayed log read or legacy offset cannot replay pre-click travel', async (t) => {
  for (const legacy of [false, true]) {
    let page = await openPage(t, { clientLog: playing, config: configAt(5) });
    await refresh(page, login(), enter('The Red Vale'));
    fs.appendFileSync(page.app.logPath, logText(enter('Ogham Farmlands'), enter('The Red Vale')));
    if (legacy) await refresh(page);
    await next(page);
    if (legacy) {
      const config = page.app.readConfig();
      delete config.guideEdits.actions[0].moves[0].visitOffset;
      page = await openPage(t, { config });
    }
    await refresh(page, levelUp('Hero', 45));
    assert.equal(progress(page).manualStepOrder, 6);
  }
});

test('RC24 Windows confirms empty args and leaves a Task Manager disable alone', async (t) => {
  if (process.platform !== 'win32') return;
  const app = await startMainApp(t);
  let enabled = true;
  app.electronApp.getLoginItemSettings = ({ path }) => ({ openAtLogin: true, launchItems: [{ executablePath: path, args: [], enabled }] });
  await app.invoke('overlay:save-client-config', { autoStartWithPoe2: true });
  assert.equal(app.readConfig().autoStartPending, false);
  enabled = false;
  await app.invoke('overlay:save-client-config', { autoStartPending: true });
  await app.invoke('overlay:save-client-config', { hasSeenTutorial: true });
  assert.equal(app.loginSettings.length, 1);
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
require('./helpers/isolated-env');
const { startMainApp } = require('./helpers/main-app');
const { enter, login, logLine, logText, levelUp, openPage, savedBuild } = require('./helpers/renderer-page');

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
    await page.advance(31000);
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
    await page.advance(31000);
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

test('RC25 offline progress belongs to each loaded build, even after live identification', async (t) => {
  let config = {};
  for (const name of ['Alpha', 'Beta']) {
    const page = await openPage(t, { config, builds: [savedBuild(name)] });
    await page.receive('overlay:open-drawer', { tab: 'build' });
    assert.equal(page.evaluate('getManualCharKey()'), name.toLowerCase());
    assert.ok(!page.evaluate('pendingLogin()'));
    assert.ok(!page.evaluate('getActiveCharProgress().checkedRewards?.length'));
    await tick(page, name === 'Alpha' ? 'a1_crowbell_sp' : 'a1_beira_coldres');
    await next(page);
    config = page.app.readConfig();
    assert.ok(config.characterProgress[name.toLowerCase()]?.checkedRewards?.length);
    if (name === 'Beta') {
      await refresh(page, login(), enter('Clearfell'), levelUp('Gamma', 10));
      assert.ok(!page.app.readConfig().characterProgress.gamma?.checkedRewards?.length);
      assert.deepEqual(page.app.readConfig().characterProgress.alpha.checkedRewards, ['a1_crowbell_sp']);
    }
  }
});

test('RC25 transient log lock resumes the live cursor and retains identity and a town Back pin', async (t) => {
  const page = await openPage(t, { clientLog: playing, config: configAt(5) });
  const open = fs.promises.open;
  let locked = false;
  t.mock.method(fs.promises, 'open', async (file, ...args) => {
    if (locked && file === page.app.logPath) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return open(file, ...args);
  });
  await refresh(page, logLine('x'.repeat(800000)));
  const events = [];
  for (const event of ['whisper', 'verisium']) page.app.logWatcher.on(event, () => events.push(event));
  locked = true;
  await refresh(page, enter('Hunting Grounds'), logLine('@From Buyer: hi'),
    logLine("Farrow: These inscriptions... I've never laid eyes on them before."));
  locked = false;
  await refresh(page);
  assert.equal(page.evaluate('getShownCharacterName()'), 'Hero');
  assert.deepEqual(events, ['whisper', 'verisium']);
  await refresh(page, enter('Cemetery of the Eternals'));
  await page.advance(31000);
  for (let i = 0; i < 2; i++) await page.evaluate('nudgeQuestStep(-1)');
  await refresh(page, enter('Clearfell Encampment'));
  assert.equal(progress(page).manualStepOrder, 5);
  locked = true;
  await refresh(page);
  locked = false;
  await refresh(page);
  await page.advance(31000);
  assert.equal(progress(page).manualStepOrder, 5);
  assert.deepEqual(events, ['whisper', 'verisium']);
});

test('RC25 an offset request for Next cannot erase a more recent reward check', async (t) => {
  const page = await openPage(t, { clientLog: playing, config: configAt(5) });
  await refresh(page, login(), enter('The Red Vale'));
  const held = page.hold('guide:click-offset');
  const pending = next(page);
  await tick(page);
  await held[0].go();
  await pending;
  await refresh(page, levelUp('Hero', 45));
  assert.deepEqual(progress(page).checkedRewards, ['a1_crowbell_sp']);
  assert.equal(progress(page).manualStepOrder, 6);
});

test('RC25 a delayed save crossing recovery applies each Next once', async (t) => {
  const prior = await openPage(t, { clientLog: playing, config: configAt(5) });
  fs.renameSync(prior.app.logPath, prior.app.logPath + '.old');
  const page = await openPage(t, { config: prior.app.readConfig() });
  await next(page);
  const held = page.hold('overlay:save-client-config');
  const delayed = next(page);
  fs.writeFileSync(prior.app.logPath, logText(login(), enter('The Red Vale')));
  await refresh(page);
  await held[0].go();
  await delayed;
  await refresh(page, levelUp('Hero', 45));
  assert.equal(progress(page).manualStepOrder, 7);
});

test('RC25 late and early identification agree through backtracking, detours, towns and branching zones', async (t) => {
  const routes = [
    [5, 'The Grim Tangle', 'Cemetery of the Eternals', 'The Grim Tangle'],
    [9, 'Ogham Village', 'Felled Hideout', 1],
    [15, 'Mawdun Mine', "Traitor's Passage", 'Trial of the Sekhemas', 1],
    [20, 'The Jungle Ruins', 'The Chimeral Wetlands', 'Temple of Chaos', -1],
    [8, 'Hunting Grounds', 'Freythorn', 'tick', 'Hunting Grounds', 1],
    [29, 'Arastas', 'The Excavation', 'Kingsmarch', -1],
    [29, 'Arastas', 'The Excavation', 'Volcanic Warrens', 'Kingsmarch', 1],
    [29, 'Arastas', 'The Excavation', 'Volcanic Warrens', 'Whakapanu Island', 'Kingsmarch', 1, 1],
    [15, 'Keth', 1, 1, 'Ardura Caravan', -1],
    [5, 'Cemetery of the Eternals', -1, 'brief', 'Cemetery of the Eternals'],
  ];
  for (const [step, first, ...route] of routes) {
    const run = async (late) => {
      const page = await openPage(t, { clientLog: playing, config: configAt(step) });
      await refresh(page, login(), enter(first), ...(late ? [] : [levelUp('Hero', 45)]));
      await page.advance(31000);
      for (const action of route) {
        if (typeof action === 'number') await page.evaluate('nudgeQuestStep(' + action + ')');
        else if (action === 'tick') await tick(page, 'a1_king_spirit');
        else {
          await refresh(page, enter(action === 'brief' ? 'Ogham Village' : action));
          await page.advance(action === 'brief' ? 1000 : 31000);
        }
      }
      const shown = view(page);
      await refresh(page, levelUp('Hero', 46));
      const { manualStepOrder, questProgressOrder } = progress(page);
      return [shown, view(page), manualStepOrder || questProgressOrder];
    };
    const early = await run(false);
    assert.deepEqual(await run(true), early, [first, ...route].join(' / '));
    if (route.includes('brief')) assert.equal(early[2], 7);
  }
});

test('RC25 delayed Next survives an intervening level-up or a faster reward save', async (t) => {
  for (const lateOffset of [true, false]) {
    const page = await openPage(t, { clientLog: playing, config: configAt(5) });
    await refresh(page, login(), enter('The Red Vale'));
    const held = page.hold(lateOffset ? 'guide:click-offset' : 'overlay:save-client-config');
    const delayed = next(page);
    await page.idle();
    if (lateOffset) await refresh(page, levelUp('Hero', 45));
    else {
      const reward = tick(page);
      await held[1].go();
      await reward;
    }
    await held[0].go();
    await delayed;
    if (!lateOffset) await refresh(page, levelUp('Hero', 45));
    assert.equal(progress(page).manualStepOrder, 6);
    if (!lateOffset) assert.deepEqual(progress(page).checkedRewards, ['a1_crowbell_sp']);
  }
});

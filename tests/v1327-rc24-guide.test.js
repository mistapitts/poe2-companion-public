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

const cemetery = 'Cemetery of the Eternals';
function lockLog(t, page) {
  const open = fs.promises.open;
  return t.mock.method(fs.promises, 'open', async (file, ...args) => {
    if (file === page.app.logPath) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return open(file, ...args);
  });
}

test('RC26 identification and a brief log lock both retain the first 25 seconds of a visit', async t => {
  for (const late of [true, false]) {
    const page = await openPage(t, { clientLog: playing, config: configAt(5) });
    await refresh(page, login(), enter(cemetery), ...(late ? [] : [levelUp('Hero', 45)]));
    await page.advance(25000);
    if (late) await refresh(page, levelUp('Hero', 45));
    else {
      const lock = lockLog(t, page);
      await refresh(page);
      lock.mock.restore();
      await refresh(page);
    }
    assert.equal(progress(page).questProgressOrder, 5);
    await page.advance(6000);
    assert.equal(progress(page).questProgressOrder, 7);
    assert.equal(page.evaluate('getShownCharacterName()'), 'Hero');
  }
});

test('RC26 a lock keeps an unnamed HUD and recovers an entire completed visit before town', async t => {
  const page = await openPage(t, { clientLog: logText(login(), enter('Clearfell')), config: configAt(6) });
  const first = lockLog(t, page);
  await refresh(page);
  assert.equal(page.evaluate('state.currentZone'), 'Clearfell');
  first.mock.restore();
  await refresh(page);
  assert.equal(page.evaluate('state.currentZone'), 'Clearfell');
  await refresh(page, levelUp('Hero', 44));
  const lock = lockLog(t, page);
  await refresh(page, enter(cemetery), enter('Clearfell Encampment').map(l => l.replace('10:00:00', '10:00:46')));
  lock.mock.restore();
  await refresh(page);
  assert.ok(progress(page).visitedZones.includes(cemetery));
  assert.equal(progress(page).questProgressOrder, 7);
});

test('RC26 settled clicks survive restart and Back applies to only the original visit', async t => {
  for (const restart of [true, false]) {
    let page = await openPage(t, { clientLog: playing, config: configAt(5) });
    await refresh(page, login(), enter(cemetery));
    await page.advance(31000);
    if (restart) {
      await next(page);
      page = await openPage(t, { config: page.app.readConfig() });
    } else {
      await page.evaluate('nudgeQuestStep(-1)');
      await refresh(page, enter('Clearfell'));
      await refresh(page, enter(cemetery));
    }
    await refresh(page, levelUp('Hero', 45));
    await page.advance(31000);
    assert.equal(progress(page).questProgressOrder, restart ? 8 : 7);
  }
});

test('RC26 a higher saved step survives a lower manual pin, and older saves use visited zones', async t => {
  for (const late of [true, false]) {
    const page = await openPage(t, { clientLog: playing, config: { characterProgress: { hero: { questProgressOrder: 12, manualStepOrder: 5 } } } });
    await refresh(page, login(), enter(cemetery), ...(late ? [] : [levelUp('Hero', 45)]));
    await page.advance(31000);
    await next(page);
    if (late) await refresh(page, levelUp('Hero', 45));
    assert.equal(progress(page).questProgressOrder, 13);
  }
  const page = await openPage(t, { clientLog: logText(login(), enter('The Grim Tangle')),
    config: { characterProgress: { hero: { visitedZones: ['Ogham Manor'] } } } });
  await refresh(page, levelUp('Hero', 45));
  assert.equal(progress(page).questProgressOrder, 13);
});

test('RC26 resetting an uncheck removes it from disk, and offline Verisium uses the open build', async t => {
  const id = 'v_a4_isle_of_kin';
  const page = await openPage(t, { clientLog: logText(login(), enter('Isle of Kin')) });
  await page.evaluate("toggleVerisiumEntryAtomic('v_a4_isle_of_kin', false)");
  assert.ok(page.app.readConfig().guideEdits.actions.some(a => a.entryId === id));
  await page.evaluate("toggleVerisiumEntryAtomic('v_a4_isle_of_kin', null, { reset: true })");
  assert.ok(!page.app.readConfig().guideEdits?.actions.some(a => a.entryId === id));
  await refresh(page, levelUp('Alpha', 44));
  fs.renameSync(page.app.logPath, page.app.logPath + '.old');
  const offline = await openPage(t, { config: page.app.readConfig(), builds: [savedBuild('Beta')] });
  await offline.receive('overlay:open-drawer', { tab: 'build' });
  if (!offline.evaluate('getLoadedBuildCharacterName()')) await offline.click('build-open-saved-btn');
  assert.equal(offline.evaluate('getLoadedBuildCharacterName()'), 'Beta');
  await offline.evaluate("toggleVerisiumEntryAtomic('v_a4_isle_of_kin', true)");
  const map = offline.app.readConfig().verisiumProgressByScope;
  assert.ok(Object.entries(map).some(([key, values]) => key.endsWith('|beta') && values[id]?.status === 'manual'));
});

test('RC26 HUD shows the Blind Beast reward and refreshes a book immediately', async t => {
  const page = await openPage(t, { clientLog: logText(login(), enter('Isle of Kin'), levelUp('Hero', 44)) });
  page.evaluate('state.clientConfig.zoneGuideOptions = { showBossTips: false, showRewardsAdvisor: true }; renderZoneGuideWidget()');
  assert.match(page.text('zone-widget-body'), /Blank Greater Rune/);
  await refresh(page, enter('Hunting Grounds'));
  await page.receive('overlay:quest-progress', { kind: 'reward', characterName: 'Hero', rewardId: 'a1_crowbell_sp' });
  assert.match(page.text('zone-widget-body'), /Done ·/);
});

test('RC27 same-zone relog starts a new dwell even when identified in the same read', async t => {
  const page = await openPage(t, { clientLog: playing, config: configAt(4) });
  await refresh(page, login(), enter('The Red Vale'), levelUp('Hero', 45));
  await page.advance(31000);
  assert.equal(progress(page).questProgressOrder, 5);
});

test('RC27 a delayed read credits a completed trip for an identified character', async t => {
  const page = await openPage(t, { clientLog: playing, config: configAt(5) });
  await refresh(page, enter('Clearfell Encampment'));
  await refresh(page, enter(cemetery), enter('Clearfell Encampment').map(l => l.replace('10:00:00', '10:00:46')));
  assert.ok(progress(page).visitedZones.includes(cemetery));
  assert.equal(progress(page).questProgressOrder, 7);
});

test('RC27 Back during a lock stays after visits already credited in the same login', async t => {
  const page = await openPage(t, { clientLog: playing, config: configAt(5) });
  await refresh(page, enter(cemetery));
  await page.advance(31000);
  await refresh(page, enter('Clearfell Encampment'));
  await page.evaluate('nudgeQuestStep(-1)');
  assert.equal(progress(page).manualStepOrder, 6);
  const lock = lockLog(t, page);
  await refresh(page);
  await page.evaluate('nudgeQuestStep(-1)');
  lock.mock.restore();
  await refresh(page);
  await page.advance(31000);
  assert.equal(progress(page).manualStepOrder, 5);
});

test('A same-zone return in one poll gets a fresh dwell after Back', async t => {
  const page = await openPage(t, { clientLog: playing, config: configAt(5) });
  await refresh(page, enter(cemetery));
  await page.advance(31000);
  await page.evaluate('nudgeQuestStep(-1)');
  assert.equal(progress(page).manualStepOrder, 6);
  await refresh(page, enter('Clearfell'), enter(cemetery));
  assert.equal(progress(page).manualStepOrder, 6);
  await page.advance(31000);
  assert.equal(progress(page).manualStepOrder, null);
  assert.equal(progress(page).questProgressOrder, 7);
});

test('Completed visits survive poll and login boundaries for the correct player', async t => {
  for (const logout of [false, true]) {
    const page = await openPage(t, { clientLog: playing, config: configAt(5) });
    const later = zone => enter(zone).map(l => l.replace('10:00:00', '10:00:48'));
    if (!logout) await refresh(page, enter(cemetery));
    if (logout) await refresh(page, enter(cemetery), later('Clearfell Encampment'), login(), enter('Clearfell'), levelUp('Next', 12));
    else await refresh(page, later('Clearfell Encampment'), later('Clearfell'));
    assert.equal(progress(page).questProgressOrder, 7);
    assert.ok(progress(page).visitedZones.includes(cemetery));
    assert.ok(!page.app.readConfig().characterProgress.next?.visitedZones?.includes(cemetery));
  }
});

test('Back survives a restart for the same visit, whether it ends before or after the timer', async t => {
  for (const wait of [1000, 31000]) {
    const page = await openPage(t, { clientLog: playing, config: configAt(5) });
    await refresh(page, enter(cemetery));
    await page.advance(31000);
    await page.evaluate('nudgeQuestStep(-1)');
    const restart = await openPage(t, { config: page.app.readConfig() });
    await restart.advance(wait);
    await refresh(restart, enter('Clearfell Encampment').map(l => l.replace('10:00:00', '10:00:48')));
    assert.equal(progress(restart).manualStepOrder, 6);
    await refresh(restart, enter(cemetery));
    await restart.advance(31000);
    assert.equal(progress(restart).questProgressOrder, 7);
    assert.equal(progress(restart).manualStepOrder, null);
  }
});

test('Travel during startup belongs to the departed player and later logins cannot change their act', async t => {
  const page = await openPage(t, { clientLog: playing, config: configAt(5), beforeOpen: async app => {
    fs.appendFileSync(app.logPath, logText(enter(cemetery), enter('Clearfell Encampment').map(l => l.replace('10:00:00', '10:00:48')),
      login(), enter('Keth'), levelUp('Next', 20)));
    await app.logWatcher._poll();
  } });
  assert.equal(progress(page).questProgressOrder, 7);
  assert.ok(progress(page).visitedZones.includes(cemetery));
  await refresh(page, login(), enter('Oriath Harbour'), levelUp('Alt', 55), login());
  assert.ok(page.app.readConfig().characterProgress.alt.visitedZones.includes('Oriath Harbour'));
  await refresh(page, enter('Keth'), levelUp('Next', 21));
  assert.equal(page.app.readConfig().autoCharacter.furthestAct, 'Act 2');
  await refresh(page, enter('Clearfell'));
  assert.match(page.text('zone-widget-act'), /Act 1 · −10%/);
});

test('Checking a prerequisite advances, and Kingsmarch does not steal an earlier quest', async t => {
  for (const [zone, order, destination] of [["Jiquani's Sanctum", 27.2, 'The Matlan Waterways'],
    ['Apex of Filth', 27.7, 'Temple of Kopec'], ['The Excavation', 35.7, 'Ngakanu']]) {
    const page = await openPage(t, { clientLog: logText(login(), enter(zone), levelUp('Hero', 43)), config: configAt(order) });
    await next(page);
    assert.equal(view(page), destination);
    assert.ok(page.text('zone-widget-body').includes('· ' + destination + ')'), page.text('zone-widget-body'));
  }
  const page = await openPage(t, { clientLog: logText(login(), enter('Infested Barrens'), levelUp('Hero', 36)), config: configAt(24) });
  await refresh(page, enter('Kingsmarch'));
  assert.equal(view(page), 'Infested Barrens');
  await refresh(page, enter('Aggorat'), enter('The Black Chambers'));
  await page.advance(31000);
  await refresh(page, enter('Kingsmarch'));
  for (let i = 0; i < 3; i++) await page.evaluate('nudgeQuestStep(-1)');
  assert.equal(view(page), 'Utzaal');
  for (const zone of ['Aggorat', 'The Black Chambers']) {
    await next(page);
    assert.equal(view(page), zone);
  }
});

test('Optional island clicks never credit another boss and Back retraces the final island', async t => {
  const page = await openPage(t, { clientLog: logText(login(), enter('Shrike Island'), levelUp('Hero', 47)), config: configAt(33.8) });
  await refresh(page, enter('Whakapanu Island'));
  await next(page);
  assert.ok(!progress(page).stepsMarkedDone.includes('Shrike Island'));
  await refresh(page, enter('Kingsmarch'));
  assert.match(page.text('zone-widget-body'), /0\/3/);
  const config = configAt(34.4);
  config.characterProgress.hero.stepsMarkedDone = ['Volcanic Warrens', 'Shrike Island'];
  const last = await openPage(t, { config, clientLog: logText(login(), enter('Solitary Confinement'), levelUp('Hero', 47)) });
  for (const zone of ['Arastas', 'The Excavation', 'Ngakanu']) {
    await next(last);
    assert.equal(view(last), zone);
  }
  for (const zone of ['The Excavation', 'Arastas', 'Solitary Confinement']) {
    await last.evaluate('nudgeQuestStep(-1)');
    assert.equal(view(last), zone);
  }
});

test('Optional quest confirmation advances once and Back removes the local mark without rewinding the route', async t => {
  for (const [zone, order] of [['The Azak Bog', 26], ['Mud Burrow', 4], ['Whakapanu Island', 33.8], ['Freythorn', 10]]) {
    const page = await openPage(t, { config: configAt(order), clientLog: logText(login(), enter(zone), levelUp('Hero', 44)) });
    const before = view(page);
    await next(page);
    assert.ok(progress(page).stepsMarkedDone.includes(zone), zone);
    await page.evaluate('nudgeQuestStep(-1)');
    assert.equal(view(page), before, zone);
    assert.equal(progress(page).questProgressOrder, order, zone);
    assert.ok(!progress(page).stepsMarkedDone.includes(zone), zone);
  }
  for (const [zone, order] of [['Freythorn', 0], ['Freythorn', 8], ['The Azak Bog', 25], ['The Molten Vault', 27.6]]) {
    const page = await openPage(t, { config: configAt(order), clientLog: logText(login(), enter(zone), levelUp('Hero', 44)) });
    await next(page);
    const first = view(page);
    assert.ok(first, zone);
    if (!order) assert.equal(first, 'Ogham Farmlands');
    await next(page);
    assert.notEqual(view(page), first, zone);
    if (!order) assert.equal(view(page), 'Ogham Village');
  }
});

test('A later branch confirmation or boss line supersedes an untick', async t => {
  for (const dialogue of [false, true]) {
    const page = await openPage(t, { config: configAt(31.5), clientLog: logText(login(), enter('Volcanic Warrens'), levelUp('Hero', 47)) });
    const id = 'pickup_weapon_piece_isle_of_kin';
    await tick(page, id);
    await page.evaluate("patchCharProgressAtomic('hero', { manualToggle: { rewardId: 'pickup_weapon_piece_isle_of_kin', checked: false } })");
    assert.equal(view(page), 'Volcanic Warrens');
    if (dialogue) await refresh(page, logLine('Matiki: My thanks to you.'));
    else await next(page);
    assert.ok(!progress(page).uncheckedRewards.includes(id));
    assert.equal(view(page), 'Shrike Island');
  }
});

test('Weapon checkboxes retain the Kingsmarch hand-in and Back follows the last checked island', async t => {
  const page = await openPage(t, { config: configAt(34.4), clientLog: logText(login(), enter('Arastas'), levelUp('Hero', 47), enter('Kingsmarch')) });
  for (const piece of ['isle_of_kin', 'shrike_island', 'abandoned_prison']) await tick(page, 'pickup_weapon_piece_' + piece);
  await page.evaluate('renderZoneGuideWidget()');
  assert.match(page.text('zone-widget-body'), /3\/3 Weapon Pieces.*Hooded One/);
  assert.equal(view(page), 'Arastas');
  await page.evaluate('nudgeQuestStep(-1)');
  assert.equal(view(page), 'Solitary Confinement');
  await next(page);
  assert.equal(view(page), 'Arastas');
});

test('Resistance follows recorded acts through character changes and level 66', async t => {
  const page = await openPage(t, { clientLog: logText(login(), enter('Jungle Ruins'), levelUp('Hero', 44), enter('Clearfell')) });
  await refresh(page, login(), enter('Clearfell'), levelUp('Alt', 6));
  assert.match(page.text('zone-widget-act'), /0% res/);
  await refresh(page, login(), enter('Clearfell'), levelUp('Hero', 45));
  assert.match(page.text('zone-widget-act'), /−20% res/);
  await refresh(page, enter("Asala's Dream"), levelUp('Hero', 65));
  assert.match(page.text('zone-widget-act'), /−50% res/);
  await refresh(page, levelUp('Hero', 66));
  await page.evaluate('renderZoneGuideWidget()');
  assert.match(page.text('zone-widget-act'), /−50% res/);
  await refresh(page, enter('The Ziggurat Refuge'), enter('Clearfell'));
  assert.match(page.text('zone-widget-act'), /−60% res/);
});

test('Startup discards queued visits belonging to a retired character with the same name', async t => {
  const old = logText(login(), enter('The Black Chambers'), levelUp('Hero', 44));
  const fresh = logText(login(), enter('The Riverbank'), levelUp('Hero', 2)).replaceAll('10:00:00', '10:02:00');
  const page = await openPage(t, { clientLog: old + fresh, config: { characterLevels: { hero: { level: 44, at: '2026/12/22 09:00:00' } } } });
  assert.equal(page.app.readConfig().archivedProgress.at(-1).level, 44);
  assert.equal(view(page), 'The Riverbank');
  assert.deepEqual(progress(page).visitedZones, ['The Riverbank']);
  assert.match(page.text('zone-widget-act'), /Act 1 · 0%/);
});

test('Voyage, expedition dialogue and legacy Farrow evidence precede the final hand-in', async t => {
  const evidence = 'Farrow: Best we get a move on soon, eh?';
  for (const legacy of [false, true]) {
    const config = legacy ? { verisiumProgress: { v_a4_vault: { status: 'auto', source: 'clientlog', evidence } } } : {};
    const page = await openPage(t, { config, clientLog: logText(login(), enter("Plunder's Point"), levelUp('Hero', 50)) });
    await page.receive('overlay:open-drawer', { tab: 'guide' });
    await page.click('.guide-subtab-btn[data-guide-sub="verisium"]');
    assert.match(page.text('guide-accordion'), /4 \/ 5/);
    if (legacy) assert.match(page.text('guide-accordion'), /Expedition complete/);
    await refresh(page, enter('Deserted Post'), logLine(evidence));
    assert.match(page.text('guide-accordion'), /4 \/ 5/);
    assert.match(page.text('guide-accordion'), /Next Step to Unlock:.*Return to Farrow in Kingsmarch/);
    assert.match(page.text('zone-widget-body'), /Expedition complete/);
    assert.doesNotMatch(page.text('zone-widget-body'), /NOT FOUND YET|Complete the Expedition/);
    await refresh(page, enter('Whakapanu Island'));
    assert.match(page.text('zone-widget-body'), /Map Piece Collected/);
  }
});

test('Back from a local detour retains an existing manual pin', async t => {
  const config = configAt(26);
  config.characterProgress.hero.manualStepOrder = 26;
  const page = await openPage(t, { config, clientLog: logText(login(), enter('The Azak Bog'), levelUp('Hero', 44)) });
  await next(page);
  await page.evaluate('nudgeQuestStep(-1)');
  assert.equal(progress(page).manualStepOrder, 26);
  assert.ok(!progress(page).stepsMarkedDone.includes('The Azak Bog'));
});

test('An Act 6 step confirmation can correct an unchecked cocoon', async t => {
  const page = await openPage(t, { config: configAt(54), clientLog: logText(login(), enter("Asala's Dream"), levelUp('Hero', 65)) });
  await tick(page, 'pickup_asala_s_cocoon');
  await page.evaluate("patchCharProgressAtomic('hero', { manualToggle: { rewardId: 'pickup_asala_s_cocoon', checked: false } })");
  assert.equal(view(page), "Asala's Dream");
  await next(page);
  assert.equal(view(page), "Doryani's Dream");
  assert.ok(!progress(page).uncheckedRewards.includes('pickup_asala_s_cocoon'));
});

const pieceId = 'pickup_weapon_piece_isle_of_kin';
const matiki = logLine('Matiki: My thanks to you.');
const uncheckPiece = page => page.evaluate("patchCharProgressAtomic('hero', { manualToggle: { rewardId: 'pickup_weapon_piece_isle_of_kin', checked: false } })");
const back = page => page.evaluate('nudgeQuestStep(-1)');

test('A final boss line in a live poll stays off a recreated character', async t => {
  const page = await openPage(t, { clientLog: logText(login(), enter('Volcanic Warrens'), levelUp('Hero', 44)) });
  const fresh = logText(login(), enter('The Riverbank'), levelUp('Hero', 2)).replaceAll('10:00:00', '10:02:00');
  fs.appendFileSync(page.app.logPath, logText(matiki) + fresh);
  await refresh(page);
  assert.equal(page.app.readConfig().archivedProgress.at(-1).level, 44);
  assert.deepEqual(progress(page).visitedZones, ['The Riverbank']);
  assert.ok(!progress(page).completedDialogueZones?.length);
  assert.equal(view(page), 'The Riverbank');
});

test('A buffered boss line cannot reverse a newer correction, and Back restores a re-confirmed pickup', async t => {
  const page = await openPage(t, { config: configAt(31.5), clientLog: logText(login(), enter('Volcanic Warrens'), levelUp('Hero', 47)) });
  fs.appendFileSync(page.app.logPath, logText(matiki));
  await uncheckPiece(page);
  await refresh(page);
  assert.ok(progress(page).uncheckedRewards.includes(pieceId));
  assert.equal(view(page), 'Volcanic Warrens');
  await next(page);
  assert.equal(view(page), 'Shrike Island');
  await back(page);
  assert.ok(progress(page).uncheckedRewards.includes(pieceId));
  assert.equal(view(page), 'Volcanic Warrens');
  await refresh(page, matiki);
  assert.equal(view(page), 'Shrike Island');
});

test('A provisional party credit restores the prior manual correction', async t => {
  const config = { characterProgress: { friend: { uncheckedRewards: [pieceId] } } };
  const page = await openPage(t, { config, clientLog: playing });
  await refresh(page, login(), enter('Volcanic Warrens'), levelUp('Friend', 47), matiki);
  assert.ok(!page.app.readConfig().characterProgress.friend.uncheckedRewards.includes(pieceId));
  await refresh(page, levelUp('Hero', 45));
  assert.ok(page.app.readConfig().characterProgress.friend.uncheckedRewards.includes(pieceId));
  assert.ok(progress(page).completedDialogueZones.includes('Volcanic Warrens'));
});

test('Back after advancing past a pinned detour undoes only the detour', async t => {
  const config = configAt(26);
  config.characterProgress.hero.manualStepOrder = 26;
  const page = await openPage(t, { config, clientLog: logText(login(), enter('The Azak Bog'), levelUp('Hero', 44)) });
  const before = view(page);
  await next(page);
  await next(page);
  await back(page);
  assert.equal(view(page), before);
  await back(page);
  assert.equal(view(page), before);
  assert.ok(!progress(page).stepsMarkedDone.includes('The Azak Bog'));
});

test('Act 4 remembers island order, manual Shrike credit and the return to Arastas', async t => {
  for (const manual of [true, false]) {
    const config = configAt(34.4);
    config.characterProgress.hero.completedDialogueZones = ['Solitary Confinement', 'Volcanic Warrens'];
    const page = await openPage(t, { config, clientLog: logText(login(), enter('Solitary Confinement'), enter('Volcanic Warrens'),
      enter('Shrike Island'), levelUp('Hero', 47)) });
    if (manual) await tick(page, 'pickup_weapon_piece_shrike_island');
    else await next(page);
    await refresh(page, enter('Kingsmarch'), enter('Arastas'));
    assert.match(page.text('zone-widget-body'), /The Search · Completed/);
    await refresh(page, enter('Shrike Island'), enter('Kingsmarch'));
    assert.match(page.text('zone-widget-body'), /The Search · Completed/);
    await back(page);
    assert.equal(view(page), 'Shrike Island');
    await next(page);
    assert.equal(view(page), 'Arastas');
  }
  const config = configAt(34.4);
  config.characterProgress.hero.completedDialogueZones = ['Solitary Confinement', 'Shrike Island', 'Volcanic Warrens'];
  const page = await openPage(t, { config, clientLog: logText(login(), enter('Arastas'), levelUp('Hero', 47)) });
  await back(page);
  assert.equal(view(page), 'Volcanic Warrens');
});

test('Correcting the Anvil hand-in preserves Farrow, and an alt does not inherit a legacy voyage', async t => {
  const config = { verisiumProgress: { v_a4_vault: { status: 'visited', source: 'clientlog' } } };
  const page = await openPage(t, { config, clientLog: logText(login(), enter("Plunder's Point"), levelUp('Hero', 50)) });
  await page.receive('overlay:open-drawer', { tab: 'guide' });
  await page.click('.guide-subtab-btn[data-guide-sub="verisium"]');
  await refresh(page, login(), enter('Clearfell'), levelUp('Alt', 6));
  await page.evaluate('renderPoE2GuideView()');
  assert.match(page.text('guide-accordion'), /0 \/ 5/);
  await refresh(page, login(), enter('Deserted Post'), levelUp('Hero', 51), logLine('Farrow: Best we get a move on soon, eh?'));
  for (const checked of [true, false]) await page.evaluate("toggleVerisiumEntryAtomic('v_a4_vault', " + checked + ")");
  await page.evaluate('renderPoE2GuideView()');
  assert.match(page.text('guide-accordion'), /Next Step to Unlock:.*Return to Farrow in Kingsmarch/);
});

test('Auto-Start retries a refused registration and reports pending changes in the tray and tutorial', { skip: process.platform !== 'win32' }, async t => {
  const page = await openPage(t);
  const { app } = page;
  let enabled = false;
  app.electronApp.getLoginItemSettings = command => ({ openAtLogin: true, launchItems: [{ ...command, enabled }] });
  const menu = () => app.trayMenu.find(item => /^Auto-Start/.test(item.label));
  menu().click({ checked: true });
  assert.match(menu().label, /Pending/);
  assert.equal(menu().checked, false);
  const attempts = app.loginSettings.length;
  enabled = true;
  await app.invoke('overlay:save-client-config', { autoStartWithPoe2: true });
  assert.ok(app.loginSettings.length > attempts);
  assert.equal(app.readConfig().autoStartPending, false);
  const setup = await openPage(t);
  setup.app.electronApp.setLoginItemSettings = () => { throw new Error('denied'); };
  await setup.receive('overlay:open-tutorial');
  await setup.click('tut-autostart-poe2');
  assert.match(setup.toasts.at(-1).join(' '), /Auto-Start Pending/);
  assert.equal(setup.el('tut-autostart-poe2').checked, false);
});

test('Delayed outgoing whispers cannot close a later Trade search', async t => {
  const page = await openPage(t, { clientLog: playing, config: { tradeBrowser: 'in-overlay' } });
  const open = id => page.app.invoke('overlay:open-trade-url', 'https://www.pathofexile.com/trade2/search/poe2/Standard/' + id);
  await open('first');
  const win = page.app.windows.at(-1);
  const whisper = logLine('@To Seller: Hi, I would like to buy your Bow');
  fs.appendFileSync(page.app.logPath, logText(whisper));
  await open('second');
  await refresh(page);
  assert.equal(win.isDestroyed(), false);
  await refresh(page, whisper);
  assert.equal(win.isDestroyed(), true);
});

test('A peaceful visit after exploring all islands does not complete The Search', async t => {
  const config = configAt(34.4);
  config.characterProgress.hero.completedDialogueZones = ['Solitary Confinement', 'Volcanic Warrens'];
  const page = await openPage(t, { config, clientLog: logText(login(), enter('Solitary Confinement'), enter('Volcanic Warrens'),
    enter('Shrike Island'), levelUp('Hero', 47)) });
  await refresh(page, enter('Arastas'));
  await refresh(page, enter('Shrike Island'));
  await tick(page, 'pickup_weapon_piece_shrike_island');
  await refresh(page, enter('Kingsmarch'));
  assert.match(page.text('zone-widget-body'), /3\/3 Weapon Pieces.*Speak to The Hooded One/);
  await refresh(page, enter('Arastas'));
  assert.match(page.text('zone-widget-body'), /The Search · Completed/);
});

test('Back can undo two local detours under the same pinned step', async t => {
  const config = configAt(26);
  config.characterProgress.hero.manualStepOrder = 26;
  const page = await openPage(t, { config, clientLog: logText(login(), enter('The Azak Bog'), levelUp('Hero', 44)) });
  await next(page);
  await refresh(page, enter('The Molten Vault'));
  await next(page);
  await back(page);
  assert.deepEqual(progress(page).stepsMarkedDone, ['The Azak Bog']);
  await refresh(page, enter('The Azak Bog'));
  await back(page);
  assert.equal(progress(page).manualStepOrder, 26);
  assert.deepEqual(progress(page).stepsMarkedDone, []);
});

test('Back restores the corrected cocoon when retracing several steps or a visited destination', async t => {
  for (const visited of [false, true]) {
    const config = configAt(56);
    Object.assign(config.characterProgress.hero, { stepsMarkedDone: ["Asala's Dream", "Doryani's Dream"],
      visitedZones: visited ? ["Oriana's Dream"] : [] });
    const page = await openPage(t, { config, clientLog: logText(login(), enter("Tavakai's Dream"), levelUp('Hero', 65)) });
    const id = 'pickup_tavakai_s_cocoon';
    await page.evaluate("patchCharProgressAtomic('hero', { manualToggle: { rewardId: 'pickup_tavakai_s_cocoon', checked: false } })");
    await next(page);
    assert.ok(!progress(page).uncheckedRewards.includes(id));
    if (!visited) {
      await next(page);
      await back(page);
    }
    await back(page);
    assert.ok(progress(page).uncheckedRewards.includes(id), JSON.stringify(progress(page)));
    assert.equal(view(page), "Tavakai's Dream");
  }
});

test('Reconnect bytes already on disk precede a new listing and boss correction', async t => {
  const page = await openPage(t, { clientLog: playing, config: { tradeBrowser: 'in-overlay' } });
  const whisper = logLine('@To Seller: Hi, I would like to buy your Bow');
  fs.appendFileSync(page.app.logPath, logText(login(), enter('Volcanic Warrens'), levelUp('Hero', 47), matiki, whisper));
  await uncheckPiece(page);
  await page.app.invoke('overlay:open-trade-url', 'https://www.pathofexile.com/trade2/search/poe2/Standard/second');
  const win = page.app.windows.at(-1);
  await refresh(page);
  assert.equal(win.isDestroyed(), false);
  assert.ok(progress(page).uncheckedRewards.includes(pieceId));
  await refresh(page, matiki, whisper);
  assert.ok(!progress(page).uncheckedRewards.includes(pieceId));
  assert.equal(win.isDestroyed(), true);
});

test('Recreation retains the new character’s own credits across another login in the same read', async t => {
  const legacyVault = { status: 'expedition', source: 'clientlog' };
  const config = { legacyVaultOwner: 'hero', verisiumProgress: { v_a4_vault: legacyVault } };
  const page = await openPage(t, { config, clientLog: logText(login(), enter('Clearfell'), levelUp('Hero', 85)) });
  const fresh = logText(login(), enter('Volcanic Warrens'), levelUp('Hero', 44), matiki).replaceAll('10:00:00', '10:02:00');
  const reconnect = logText(login(), enter('Kingsmarch'), levelUp('Hero', 45)).replaceAll('10:00:00', '10:04:00');
  fs.appendFileSync(page.app.logPath, fresh + reconnect);
  await refresh(page);
  assert.equal(page.app.readConfig().archivedProgress.at(-1).level, 85);
  assert.deepEqual(page.app.readConfig().archivedProgress.at(-1).legacyVault, legacyVault);
  assert.equal(page.evaluate("savedVerisiumProgress('standard|hero').v_a4_vault"), undefined);
  assert.ok(progress(page).completedDialogueZones.includes('Volcanic Warrens'));
  assert.ok(progress(page).visitedZones.includes('Volcanic Warrens'));
  assert.ok(!progress(page).visitedZones.includes('Clearfell'));
});

test('An alt’s first scoped check preserves the original expedition in both readers', async t => {
  const vault = { status: 'expedition', source: 'clientlog' };
  const config = { legacyVaultOwner: 'hero', verisiumProgress: { v_a4_vault: vault } };
  const page = await openPage(t, { config, clientLog: logText(login(), enter('Clearfell'), levelUp('Alt', 6)) });
  await page.evaluate("toggleVerisiumEntryAtomic('v_a1_grim_tangle', true)");
  const { readVerisiumScope } = require('../overlay/verisium-tracker');
  const saved = page.app.readConfig();
  assert.ok(Object.keys(saved.verisiumProgressByScope).length);
  assert.deepEqual(readVerisiumScope(saved, 'standard|hero').v_a4_vault, vault);
  assert.equal(page.evaluate("savedVerisiumProgress('standard|hero').v_a4_vault.status"), 'expedition');
  assert.equal(page.evaluate("savedVerisiumProgress('standard|alt').v_a4_vault"), undefined);
});

test('Party correction removes only the newly nested Farrow credit from a manual Anvil', async t => {
  const config = { verisiumProgressByScope: { 'conquerors_of_wraeclast|friend': { v_a4_vault: { status: 'manual', source: 'user' } } } };
  const page = await openPage(t, { config, clientLog: playing });
  await refresh(page, login(), enter('Deserted Post'), levelUp('Friend', 47));
  await refresh(page, logLine('Farrow: Best we get a move on soon, eh?'));
  const record = name => Object.entries(page.app.readConfig().verisiumProgressByScope).find(([scope]) => scope.endsWith('|' + name))?.[1].v_a4_vault;
  assert.equal(record('friend')?.expedition?.status, 'expedition');
  await refresh(page, levelUp('Hero', 45));
  assert.equal(record('friend')?.status, 'manual');
  assert.equal(record('friend')?.expedition, undefined);
  assert.equal(record('hero')?.status, 'expedition');
});

test('Installed Auto-Start restores a missing command and tutorial reflects both successful changes', { skip: process.platform !== 'win32' }, async t => {
  const app = await startMainApp(t, { config: { autoStartWithPoe2: true } });
  assert.equal(app.loginSettings.at(-1)?.path, process.execPath);
  app.loginSettings.length = 0;
  await app.invoke('overlay:save-client-config', { autoStartWithPoe2: true });
  assert.equal(app.loginSettings.at(-1)?.openAtLogin, true);
  const page = await openPage(t);
  await page.receive('overlay:open-tutorial');
  for (const enabled of [true, false]) {
    await page.click('tut-autostart-poe2');
    assert.equal(page.app.loginSettings.at(-1)?.openAtLogin, enabled);
    assert.equal(page.el('tut-autostart-poe2').checked, enabled);
    assert.equal(page.evaluate('state.clientConfig.autoStartPending'), false);
  }
});

test('A failed portable path refresh stays pending until Windows enables the command', { skip: process.platform !== 'win32' }, async t => {
  const old = process.env.PORTABLE_EXECUTABLE_FILE;
  t.after(() => { if (old === undefined) delete process.env.PORTABLE_EXECUTABLE_FILE; else process.env.PORTABLE_EXECUTABLE_FILE = old; });
  process.env.PORTABLE_EXECUTABLE_FILE = 'C:\\Portable\\Companion.exe';
  const app = await startMainApp(t, { config: { autoStartWithPoe2: true } });
  process.env.PORTABLE_EXECUTABLE_FILE = 'C:\\Moved\\Companion.exe';
  let enabled = false;
  app.electronApp.getLoginItemSettings = () => ({ openAtLogin: true, launchItems: [{ ...app.loginSettings.at(-1), enabled }] });
  const save = () => app.invoke('overlay:save-client-config', { autoStartWithPoe2: true });
  for (const failed of [true, true, false]) {
    enabled = !failed;
    const attempts = app.loginSettings.length;
    const result = await save();
    assert.equal(result.autoStartFailed, failed);
    assert.equal(result.autoStartPending, failed);
    assert.equal(app.trayMenu.find(item => /^Auto-Start/.test(item.label)).checked, !failed);
    assert.ok(app.loginSettings.length > attempts);
  }
});

test('A delayed island dialogue counts only for a later Arastas arrival', async t => {
  for (const before of [true, false]) {
    const config = configAt(34.4);
    config.characterProgress.hero.completedDialogueZones = ['Solitary Confinement', 'Shrike Island'];
    const page = await openPage(t, { config, clientLog: logText(login(), enter('Solitary Confinement'),
      enter('Shrike Island'), enter('Volcanic Warrens'), levelUp('Hero', 47)) });
    if (before) await refresh(page, matiki, enter('Kingsmarch'), enter('Arastas'));
    else {
      await refresh(page, enter('Arastas'));
      await refresh(page, enter('Volcanic Warrens'), matiki, enter('Kingsmarch'));
    }
    assert.equal(progress(page).arrivedAfterIslands, before);
  }
});

test('Buffered recreations retire each login before assigning visits and pieces, even at character select', async t => {
  const at = (minute, ...lines) => logText(...lines).replaceAll('10:00:00', '10:0' + minute + ':00');
  for (const logout of [true, false]) {
    const page = await openPage(t, { clientLog: logText(login(), enter('Clearfell'), levelUp('Hero', 85)) });
    fs.appendFileSync(page.app.logPath, at(2, login(), enter('Volcanic Warrens'), levelUp('Hero', 44), matiki)
      + (logout ? at(3, login()) : at(4, login(), enter('The Riverbank'), levelUp('Hero', 5))));
    await refresh(page);
    if (logout) {
      assert.ok(progress(page).completedDialogueZones.includes('Volcanic Warrens'));
      assert.equal(page.app.readConfig().autoCharacter.level, 44);
      fs.appendFileSync(page.app.logPath, at(4, enter('Kingsmarch'), levelUp('Hero', 45)));
      await refresh(page);
    }
    const archives = page.app.readConfig().archivedProgress;
    assert.deepEqual(archives.map(a => a.level), logout ? [85] : [85, 44]);
    assert.ok(!archives[0].progress?.visitedZones.includes('Volcanic Warrens'));
    if (!logout) assert.ok(archives[1].progress.completedDialogueZones.includes('Volcanic Warrens'));
    assert.equal(progress(page).visitedZones.includes('Volcanic Warrens'), logout);
    assert.equal(progress(page).completedDialogueZones.includes('Volcanic Warrens'), logout);
  }
});

test('A rotated log closes Trade only for outgoing whispers after the listing opened', async t => {
  for (const fresh of [false, true]) {
    const page = await openPage(t, { clientLog: playing, config: { tradeBrowser: 'in-overlay' } });
    const whisper = logLine('@To Seller: Hi, I would like to buy your Bow');
    fs.renameSync(page.app.logPath, page.app.logPath + '.old');
    fs.writeFileSync(page.app.logPath, logText(login(), whisper));
    await page.app.invoke('overlay:open-trade-url', 'https://www.pathofexile.com/trade2/search/poe2/Standard/new');
    const win = page.app.windows.at(-1);
    await refresh(page, ...(fresh ? [whisper] : []));
    assert.equal(win.isDestroyed(), fresh);
  }
});

test('The Search remembers buffered arrivals and rechecks manual credit in Arastas', async t => {
  const shrike = 'pickup_weapon_piece_shrike_island';
  for (const mode of ['reconnect', 'tick', 'next', 'correction']) {
    const config = configAt(34.4);
    config.characterProgress.hero.completedDialogueZones = ['Solitary Confinement', mode === 'reconnect' ? 'Shrike Island' : 'Volcanic Warrens'];
    const page = await openPage(t, { config, clientLog: logText(login(), enter('Solitary Confinement'), enter('Shrike Island'), enter('Volcanic Warrens'), levelUp('Hero', 47)) });
    if (mode === 'correction') await tick(page, shrike);
    if (mode === 'reconnect') await refresh(page, matiki, enter('Kingsmarch'), enter('Arastas'), login(), enter('Kingsmarch'), levelUp('Hero', 48));
    else await refresh(page, enter('Kingsmarch'), enter('Arastas'));
    if (mode === 'tick') await tick(page, shrike);
    if (mode === 'next') await next(page);
    page.evaluate('renderZoneGuideWidget()');
    assert.match(page.text('zone-widget-body'), /The Search · Completed/, mode);
    if (mode === 'correction') {
      await page.evaluate("patchCharProgressAtomic('hero', { manualToggle: { rewardId: 'pickup_weapon_piece_shrike_island', checked: false } })");
      await refresh(page, enter('Shrike Island'));
      await tick(page, shrike);
      await refresh(page, enter('Kingsmarch'));
      assert.match(page.text('zone-widget-body'), /Speak to The Hooded One/);
    }
  }
});

test('Queued Next and Back retain an unchecked weapon piece and every pinned detour', async t => {
  const page = await openPage(t, { config: configAt(31.5), clientLog: playing });
  await refresh(page, login(), enter('Volcanic Warrens'));
  await uncheckPiece(page);
  await next(page);
  await back(page);
  await refresh(page, levelUp('Hero', 45));
  assert.ok(progress(page).uncheckedRewards.includes(pieceId));
  assert.equal(view(page), 'Volcanic Warrens');
  const config = configAt(26);
  config.characterProgress.hero.manualStepOrder = 26;
  const unpinned = await openPage(t, { config: configAt(26), clientLog: playing });
  await refresh(unpinned, login(), enter('The Molten Vault'));
  await back(unpinned);
  await next(unpinned);
  await refresh(unpinned, levelUp('Hero', 45));
  const order = progress(unpinned).manualStepOrder;
  assert.ok(progress(unpinned).stepsMarkedDone.includes('The Molten Vault'));
  await back(unpinned);
  assert.equal(progress(unpinned).manualStepOrder, order);
  assert.ok(!progress(unpinned).stepsMarkedDone.includes('The Molten Vault'));

  const pinned = await openPage(t, { config, clientLog: playing });
  await refresh(pinned, login(), enter('The Azak Bog'));
  await next(pinned);
  await refresh(pinned, enter('The Molten Vault'));
  await next(pinned);
  await refresh(pinned, levelUp('Hero', 45));
  await back(pinned);
  await refresh(pinned, enter('The Azak Bog'));
  await back(pinned);
  assert.deepEqual(progress(pinned).stepsMarkedDone, []);
  assert.equal(progress(pinned).manualStepOrder, 26);
});

test('Party correction across restart separates repeated Farrow dialogue from inherited Vault credit', async t => {
  const vault = { status: 'expedition', source: 'clientlog', updatedAt: '2025-01-01T00:00:00Z' };
  const scope = 'conquerors_of_wraeclast|friend';
  for (const legacy of [true, false]) {
    const config = legacy ? { legacyVaultOwner: 'friend', verisiumProgress: { v_a4_vault: vault } }
      : { verisiumProgressByScope: { [scope]: { v_a4_vault: vault } } };
    const page = await openPage(t, { config, clientLog: playing });
    await refresh(page, login(), enter(legacy ? 'The Grim Tangle' : 'Deserted Post'), levelUp('Friend', 47));
    await refresh(page, logLine(legacy ? "Farrow: These inscriptions... I've never laid eyes on them before." : 'Farrow: Best we get a move on soon, eh?'));
    const restart = await openPage(t, { config: page.app.readConfig(), clientLog: fs.readFileSync(page.app.logPath, 'utf8') });
    await refresh(restart, levelUp('Hero', 45));
    const records = restart.app.readConfig().verisiumProgressByScope;
    assert.equal(records[scope]?.v_a4_vault?.updatedAt, vault.updatedAt);
    const hero = records[scope.replace('friend', 'hero')];
    assert.equal(hero?.v_a4_vault?.status, legacy ? undefined : 'expedition');
    if (legacy) assert.ok(hero?.v_a1_grim_tangle);
  }
});

test('Auto-Start respects repeated Windows disables, updates an open tutorial on retry and guards source launches', { skip: process.platform !== 'win32' }, async t => {
  let config = { autoStartWithPoe2: true };
  for (let n = 0; n < 3; n++) {
    const app = await startMainApp(t, { config, loginItem: { path: process.execPath, args: n === 1 ? ['--autostart'] : [], openAtLogin: n !== 1, enabled: false } });
    assert.deepEqual(app.loginSettings, []);
    config = app.readConfig();
    assert.ok(!config.autoStartPending);
  }
  const page = await openPage(t);
  await page.receive('overlay:open-tutorial');
  const apply = page.app.electronApp.setLoginItemSettings;
  page.app.electronApp.setLoginItemSettings = () => { throw new Error('busy'); };
  await page.click('tut-autostart-poe2');
  page.app.electronApp.setLoginItemSettings = apply;
  await page.app.pollFocus();
  await page.idle();
  assert.equal(page.el('tut-autostart-poe2').checked, true);
  const source = await openPage(t, { packaged: false });
  await source.receive('overlay:open-tutorial');
  assert.equal(source.el('tut-autostart-poe2').disabled, true);
  await source.app.invoke('overlay:save-client-config', { autoStartWithPoe2: true });
  assert.ok(!source.app.readConfig().autoStartPending && !source.app.readConfig().autoStartWithPoe2);
});

test('Price Check ignores a closed Trade load but reports a real opening error', async t => {
  const page = await openPage(t, { answers: { 'overlay:open-trade-url': { ok: false, superseded: true } } });
  const open = () => page.evaluate("openTradePage('https://www.pathofexile.com/trade2/search/poe2/Standard/example')");
  await open();
  assert.ok(!page.toasts.some(([title]) => title === 'Trade Did Not Open'));
  page.answer('overlay:open-trade-url', { ok: false, error: 'Unavailable' });
  await open();
  assert.deepEqual(page.toasts.at(-1), ['Trade Did Not Open', 'Unavailable']);
});

test('Trade compares the first byte of each whisper across partial lines and rotation after opening', async t => {
  for (const rotate of ['before', 'after', 'never', 'rediscover']) {
    const page = await openPage(t, { clientLog: playing, config: { tradeBrowser: 'in-overlay' } });
    const whisper = logLine('@To Seller: Hi, I would like to buy your Bow');
    const file = page.app.logPath;
    if (rotate === 'before') {
      fs.renameSync(file, file + '.old');
      fs.writeFileSync(file, logText(login()));
    }
    if (rotate !== 'after' && rotate !== 'rediscover') fs.appendFileSync(file, whisper);
    await page.app.invoke('overlay:open-trade-url', 'https://www.pathofexile.com/trade2/search/poe2/Standard/new');
    const win = page.app.windows.at(-1);
    if (rotate === 'after' || rotate === 'rediscover') {
      fs.renameSync(file, file + '.old');
      if (rotate === 'rediscover') await refresh(page);
      fs.writeFileSync(file, logText(login()));
    } else {
      await refresh(page);
      fs.appendFileSync(file, '\r\n');
      await refresh(page);
      assert.equal(win.isDestroyed(), false);
    }
    await refresh(page, whisper);
    assert.equal(win.isDestroyed(), true);
  }
});

test('Buffered retirement preserves books, pickups and expeditions at startup and live', async t => {
  const at = (minute, ...lines) => logText(...lines).replaceAll('10:00:00', '10:0' + minute + ':00');
  const old = at(1, login(), enter('Clearfell'), levelUp('Hero', 85));
  const middle = at(2, login(), enter('Hunting Grounds'), levelUp('Hero', 44),
    logLine(': You have received 2 Weapon Set Passive Skill Points.'), enter('Volcanic Warrens'), matiki,
    enter('Deserted Post'), logLine('Farrow: Best we get a move on soon, eh?'));
  const fresh = at(3, login(), enter('The Riverbank'), levelUp('Hero', 5));
  for (const startup of [true, false]) {
    const config = { characterLevels: { hero: { level: 85, at: '2026/12/22 10:00:00' } },
      characterProgress: { hero: { checkedRewards: ['a1_crowbell_sp'] } } };
    const page = await openPage(t, { config, clientLog: startup ? old + middle + fresh : old });
    if (!startup) {
      fs.appendFileSync(page.app.logPath, middle + fresh);
      await refresh(page);
    }
    const archives = page.app.readConfig().archivedProgress;
    assert.deepEqual(archives.map(entry => entry.level), [85, 44]);
    const retired = archives[1];
    assert.deepEqual(retired.progress.checkedRewards, ['a1_crowbell_sp']);
    assert.equal(retired.progress.rewardSources.a1_crowbell_sp, 'clientlog');
    assert.deepEqual(retired.progress.pieceOrder, [pieceId]);
    assert.equal(retired.verisium['conquerors_of_wraeclast|hero'].v_a4_vault.status, 'expedition');
    assert.deepEqual(progress(page).visitedZones, ['The Riverbank']);
    assert.ok(!progress(page).checkedRewards?.length);
  }
});

test('A level-up followed by character select updates the visible level in the same poll', async t => {
  const page = await openPage(t, { clientLog: playing });
  await refresh(page, levelUp('Hero', 45), login());
  assert.equal(page.app.readConfig().characterLevels.hero.level, 45);
  assert.equal(page.evaluate('state.autoCharacter.level'), 45);
});

test('Queued island corrections render and save in click order, including party reassignment', async t => {
  const page = await openPage(t, { config: configAt(31.5), clientLog: playing });
  await refresh(page, login(), enter('Volcanic Warrens'));
  await next(page);
  await uncheckPiece(page);
  assert.ok(page.evaluate('getActiveCharProgress().uncheckedRewards.includes("' + pieceId + '")'));
  await refresh(page, levelUp('Friend', 47));
  await refresh(page, levelUp('Hero', 45));
  assert.ok(progress(page).uncheckedRewards.includes(pieceId));
  assert.ok(!Object.hasOwn(page.app.readConfig().characterProgress.friend?.pickupCorrections || {}, pieceId));

  const shrike = 'pickup_weapon_piece_shrike_island';
  const config = configAt(34.4);
  Object.assign(config.characterProgress.hero, { completedDialogueZones: ['Solitary Confinement', 'Volcanic Warrens'],
    checkedRewards: [shrike], pieceOrder: [shrike], arrivedAfterIslands: true, visitedZones: ['Arastas'] });
  const pending = await openPage(t, { config, clientLog: playing });
  await refresh(pending, login(), enter('Arastas'));
  await back(pending);
  await pending.evaluate("patchCharProgressAtomic('hero', { manualToggle: { rewardId: 'pickup_weapon_piece_shrike_island', checked: false } })");
  await next(pending);
  assert.ok(!pending.evaluate('getActiveCharProgress().uncheckedRewards.includes("' + shrike + '")'));
  await refresh(pending, levelUp('Hero', 45));
  assert.ok(!progress(pending).uncheckedRewards.includes(shrike));
  assert.equal(progress(pending).arrivedAfterIslands, true);
  await refresh(pending, enter('Kingsmarch'));
  await pending.evaluate("patchCharProgressAtomic('hero', { manualToggle: { rewardId: 'pickup_weapon_piece_shrike_island', checked: false } })");
  await tick(pending, shrike);
  assert.equal(progress(pending).arrivedAfterIslands, true);
});

test('A stale confirmation recalculates the full Guide queue before claiming either move', async t => {
  const page = await openPage(t, { clientLog: playing, config: configAt(5) });
  await refresh(page, login(), enter('The Red Vale'));
  await next(page);
  await next(page);
  assert.equal(view(page), 'Cemetery of the Eternals');
  let first = true;
  page.answer('guide:claim-edits', body => {
    const request = first ? { ...body, actionIds: body.actionIds.slice(0, 1), questPatches: body.questPatches.slice(0, 1) } : body;
    first = false;
    return page.app.invoke('guide:claim-edits', request);
  });
  await refresh(page, levelUp('Hero', 45));
  assert.equal(view(page), 'Cemetery of the Eternals');
  assert.equal(progress(page).manualStepOrder, 7);
  assert.equal(page.app.readConfig().guideAssignment.actions.length, 2);
  assert.equal(page.app.readConfig().guideEdits, null);
});

test('A second click cannot publish an uncheck without its pending byte offset', async t => {
  const page = await openPage(t, { clientLog: playing, config: configAt(31.5) });
  await refresh(page, login(), enter('Volcanic Warrens'));
  fs.appendFileSync(page.app.logPath, logText(matiki));
  const held = page.hold('guide:click-offset');
  const pending = uncheckPiece(page);
  await tick(page);
  await held[0].go();
  await pending;
  await refresh(page, levelUp('Hero', 45));
  assert.ok(progress(page).uncheckedRewards.includes(pieceId));
  assert.ok(progress(page).checkedRewards.includes('a1_crowbell_sp'));
  assert.equal(view(page), 'Volcanic Warrens');
});

test('Before identification Back retraces whichever Weapon Piece was confirmed last', async t => {
  const islands = [['Volcanic Warrens', 'isle_of_kin'], ['Solitary Confinement', 'abandoned_prison'], ['Shrike Island', 'shrike_island']];
  for (const [last] of islands) {
    const config = configAt(34.4);
    const prior = islands.filter(([zone]) => zone !== last);
    Object.assign(config.characterProgress.hero, { completedDialogueZones: prior.map(([name]) => name),
      pieceOrder: prior.map(([, suffix]) => 'pickup_weapon_piece_' + suffix) });
    const page = await openPage(t, { config, clientLog: playing });
    await refresh(page, login(), enter(last));
    await next(page);
    assert.equal(view(page), 'Arastas');
    await back(page);
    assert.equal(view(page), last);
    await refresh(page, levelUp('Hero', 45));
    assert.equal(view(page), last);
  }
});

test('Correcting a piece in town restores an established arrival with Next or a check', async t => {
  const shrike = 'pickup_weapon_piece_shrike_island';
  for (const confirm of ['next', 'check']) {
    const config = configAt(34.4);
    Object.assign(config.characterProgress.hero, { completedDialogueZones: ['Solitary Confinement', 'Volcanic Warrens'],
      checkedRewards: [shrike], arrivedAfterIslands: true, visitedZones: ['Shrike Island', 'Arastas'] });
    const page = await openPage(t, { config, clientLog: logText(login(), enter('Kingsmarch'), levelUp('Hero', 47)) });
    await page.evaluate("patchCharProgressAtomic('hero', { manualToggle: { rewardId: 'pickup_weapon_piece_shrike_island', checked: false } })");
    await refresh(page, enter('Volcanic Warrens'), enter('Kingsmarch'));
    assert.equal(view(page), 'Shrike Island');
    if (confirm === 'next') await next(page);
    else await tick(page, shrike);
    assert.equal(progress(page).arrivedAfterIslands, true);
    page.evaluate('renderZoneGuideWidget()');
    assert.match(page.text('zone-widget-body'), /The Search · Completed/);
  }
});

test('Startup credits books across recreation and character select, and only fresh dialogue reverses a correction', async t => {
  const book = logLine(': You have received 2 Weapon Set Passive Skill Points.');
  for (const logout of [false, true]) {
    const config = { characterLevels: { hero: { level: 85, at: '2026/12/22 09:00:00' } },
      characterProgress: { hero: { checkedRewards: ['a1_crowbell_sp'] } } };
    const page = await openPage(t, { config, clientLog: logText(login(), enter('Hunting Grounds'), levelUp('Hero', 44), book, ...(logout ? [login()] : [])) });
    assert.equal(progress(page)?.rewardSources?.a1_crowbell_sp, 'clientlog');
    if (logout) {
      await refresh(page, enter('Kingsmarch'), levelUp('Hero', 45));
      assert.ok(progress(page).checkedRewards.includes('a1_crowbell_sp'));
    }
  }
  for (const fresh of [true, false]) {
    const page = await openPage(t, { config: configAt(31.5), clientLog: logText(login(), enter('Volcanic Warrens'), levelUp('Hero', 47)) });
    if (!fresh) fs.appendFileSync(page.app.logPath, logText(matiki));
    await uncheckPiece(page);
    if (fresh) fs.appendFileSync(page.app.logPath, logText(matiki));
    const restart = await openPage(t, { config: page.app.readConfig() });
    assert.equal(progress(restart).uncheckedRewards.includes(pieceId), !fresh);
    assert.equal(view(restart), fresh ? 'Shrike Island' : 'Volcanic Warrens');
  }
});

test('A delayed anonymous uncheck cannot reverse a newer identified check', async t => {
  const page = await openPage(t, { clientLog: playing, config: configAt(31.5) });
  await refresh(page, login(), enter('Volcanic Warrens'));
  const held = page.hold('guide:click-offset');
  const pending = uncheckPiece(page);
  await refresh(page, levelUp('Hero', 45));
  await tick(page, pieceId);
  await held[0].go();
  await pending;
  await page.idle();
  assert.ok(progress(page).checkedRewards.includes(pieceId));
  assert.ok(!progress(page).uncheckedRewards.includes(pieceId));
});

test('Checkboxes survive log recovery on either side of an offset reply, including old dialogue', async t => {
  for (const order of ['before', 'after', 'restart']) {
    const prior = await openPage(t, { config: configAt(31.5), clientLog: logText(login(), enter('Volcanic Warrens'), levelUp('Hero', 44), matiki) });
    const file = prior.app.logPath;
    fs.renameSync(file, file + '.old');
    await refresh(prior);
    const held = prior.hold('guide:click-offset');
    const pending = uncheckPiece(prior);
    await tick(prior);
    if (order === 'before') {
      fs.copyFileSync(file + '.old', file);
      await refresh(prior);
    }
    await held[0].go();
    await pending;
    if (order !== 'before') fs.copyFileSync(file + '.old', file);
    const page = order === 'restart' ? await openPage(t, { config: prior.app.readConfig() }) : prior;
    await refresh(page);
    assert.ok(progress(page).uncheckedRewards.includes(pieceId), order);
    assert.ok(progress(page).checkedRewards.includes('a1_crowbell_sp'), order);
    await refresh(page, matiki);
    assert.ok(!progress(page).uncheckedRewards.includes(pieceId), order);
  }
});

test('A carried book in the Arena is ambiguous, and repeated handshakes keep the last played login', async t => {
  const book = logLine(': You have received 2 Weapon Set Passive Skill Points.');
  const page = await openPage(t, { clientLog: logText(login(), enter('Hunting Grounds'), levelUp('Hero', 44), book, login(), login(), login()) });
  assert.equal(progress(page)?.rewardSources?.a1_crowbell_sp, 'clientlog');
  await refresh(page, enter('Keth'), levelUp('Hero', 45), login(), enter('The Grand Arena'), levelUp('Hero', 46), book);
  assert.ok(!progress(page).checkedRewards.includes('a5_thrax_sp'));
});

test('Only island visits after a correction invalidate a prior Arastas arrival', async t => {
  const shrike = 'pickup_weapon_piece_shrike_island';
  for (const restart of [false, true]) {
    const config = configAt(34.4);
    Object.assign(config.characterProgress.hero, { completedDialogueZones: ['Solitary Confinement', 'Volcanic Warrens'],
      checkedRewards: [shrike], arrivedAfterIslands: true, visitedZones: ['Shrike Island', 'Arastas'] });
    let page = await openPage(t, { config, clientLog: logText(login(), enter('Kingsmarch'), levelUp('Hero', 47)) });
    if (restart) await refresh(page, enter('Shrike Island'));
    await page.evaluate("patchCharProgressAtomic('hero', { manualToggle: { rewardId: 'pickup_weapon_piece_shrike_island', checked: false } })");
    if (restart) page = await openPage(t, { config: page.app.readConfig() });
    else await refresh(page, enter('Shrike Island'), enter('Kingsmarch'));
    if (restart) await refresh(page, enter('Kingsmarch'));
    await tick(page, shrike);
    assert.equal(progress(page).arrivedAfterIslands, restart);
  }
});

test('Embedded Trade uses the first new whisper during a gap and ignores restored history', async t => {
  const whisper = logLine('@To Seller: Hi, I would like to buy your Bow');
  for (const duringGap of [true, false]) {
    const page = await openPage(t, { clientLog: playing + logText(whisper), config: { tradeBrowser: 'in-overlay' } });
    const open = () => page.app.invoke('overlay:open-trade-url', 'https://www.pathofexile.com/trade2/search/poe2/Standard/new');
    if (!duringGap) await open();
    const file = page.app.logPath;
    fs.renameSync(file, file + '.old');
    await refresh(page);
    if (duringGap) await open();
    const win = page.app.windows.at(-1);
    fs.copyFileSync(file + '.old', file);
    if (duringGap) fs.appendFileSync(file, logText(whisper));
    await refresh(page);
    assert.equal(win.isDestroyed(), duringGap);
    if (!duringGap) {
      await refresh(page, whisper);
      assert.ok(win.isDestroyed());
    }
  }
});

test('Pending Auto-Start retries a disabled registration on launch', { skip: process.platform !== 'win32' }, async t => {
  const app = await startMainApp(t, { config: { autoStartWithPoe2: true, autoStartPending: true },
    loginItem: { path: process.execPath, args: ['--autostart'], enabled: false, openAtLogin: true } });
  assert.equal(app.loginSettings.at(-1)?.enabled, true);
  assert.equal(app.readConfig().autoStartPending, false);
});

test('Trade opened without a readable log uses whisper time when the restored prefix is unrelated', async t => {
  const opened = new Date(2026, 11, 22, 10, 1, 0).getTime();
  t.mock.method(Date, 'now', () => opened);
  for (const fresh of [false, true]) {
    const page = await openPage(t, { clientLog: playing, config: { tradeBrowser: 'in-overlay' } });
    const file = page.app.logPath;
    fs.renameSync(file, file + '.old');
    await refresh(page);
    await page.app.invoke('overlay:open-trade-url', 'https://www.pathofexile.com/trade2/search/poe2/Standard/new');
    const win = page.app.windows.at(-1);
    const whisper = logLine('@To Seller: Hi, I would like to buy your Bow');
    fs.writeFileSync(file, logText(whisper.replace('10:00:00', fresh ? '10:01:01' : '09:45:00')));
    await refresh(page);
    assert.equal(win.isDestroyed(), fresh);
  }
});

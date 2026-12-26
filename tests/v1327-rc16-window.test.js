'use strict';

// The Zone Guide, the PoE2 Guide, whispers, the HUD, the Regex Creator and the feedback window in the real page, with the
// real main process and hub behind it. Ask AI is tested in v1327-rc16-window-ask.test.js, prices are in
// v1327-rc16-window-prices.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/isolated-env');

const { enter, httpStatus, levelUp, logLine, logText, login, openPage, pobCode, savedBuild } = require('./helpers/renderer-page');

const tab = (page, name) => page.click(`.tab-btn[data-tab="${name}"]`);
const logs = (page, ...lines) => page.app.gameLogs(...lines).then(() => page.idle());

// ------------------------------------------------------------------------------------------------------------
// The Zone Guide and the PoE2 Guide
// ------------------------------------------------------------------------------------------------------------
const zone = (page) => [page.text('zone-widget-act'), page.text('zone-widget-name')];
const zoneText = (page) => page.text('zone-widget-body');
const isMinimized = (page) => page.el('widget-zoneGuide').classList.contains('zone-minimized');
const progressOf = (page, name) => page.app.readConfig().characterProgress?.[name];
const furthestAct = (page) => page.app.readConfig().autoCharacter.furthestAct;
const inZones = (name, level, ...zones) => ({ clientLog: logText(login(), ...zones.map(enter), levelUp(name, level)) });
const nextStep = (page) => page.click('zone-step-next-btn');
async function openGuide(page, subTab) {
  await page.receive('overlay:open-drawer', { tab: 'guide' });
  await page.click(`.guide-subtab-btn[data-guide-sub="${subTab}"]`);
}
/** The checkbox of a permanent reward. */
const reward = (page, words) => page.all('#guide-accordion input').find((box) => box.type === 'checkbox' && box.parentNode.textContent.includes(words));
const COLD = 'Permanent Cold Resistance';
const SPIRIT = 'Permanent Maximum Spirit';
/** Ticks or clears a box. The page may answer it by drawing the list again. */
async function tick(page, box, checked = true) {
  box.checked = checked;
  box.dispatch('change');
  await page.idle();
}
async function pressHotkey(page, key) {
  page.app.helper.foreground = 'Path of Exile 2';
  page.app.helper.emit('EVENT|FOREGROUND|');
  await page.app.pollFocus();
  await page.app.hotkeys.get(key)();
  await page.app.sleep(50);
  await page.idle();
}

test('RC16 two builds without a game log have their own permanent buffs', async (t) => {
  const page = await openPage(t, { builds: [savedBuild('Mage'), savedBuild('Hero')] });
  await page.receive('overlay:open-drawer', { tab: 'build' });
  await openGuide(page, 'buffs');
  await tick(page, reward(page, COLD));
  assert.deepEqual(progressOf(page, 'hero')?.checkedRewards, ['a1_beira_cold'], 'RC15 saved it for nobody in particular');

  await tab(page, 'build');
  await page.click('build-paste-toggle-btn');
  await page.type('build-paste-input', pobCode({ name: 'Mage', level: 30 }));
  await page.click('build-paste-import-btn');
  assert.match(page.text('build-char-summary'), /Mage/);
  await openGuide(page, 'buffs');
  assert.equal(reward(page, COLD).checked, false);
  await tick(page, reward(page, SPIRIT));
  assert.deepEqual([progressOf(page, 'hero').checkedRewards, progressOf(page, 'mage').checkedRewards], [['a1_beira_cold'], ['a1_king_spirit']]);
});

test('RC16 what was ticked before the build had a name is not lost', async (t) => {
  const page = await openPage(t, { builds: [savedBuild('Hero')], config: { characterProgress: { default: { visitedZones: ['Clearfell'], checkedRewards: ['a1_beira_cold'] } } } });
  await page.receive('overlay:open-drawer', { tab: 'build' });
  await openGuide(page, 'buffs');
  assert.equal(reward(page, COLD).checked, true);
  await tick(page, reward(page, SPIRIT));
  assert.deepEqual(progressOf(page, 'hero').checkedRewards, ['a1_beira_cold', 'a1_king_spirit']);

  // A character of the game log did not earn it.
  const played = await openPage(t, { ...inZones('Mage', 5, 'Clearfell'), config: { characterProgress: { default: { visitedZones: [], checkedRewards: ['a1_beira_cold'] } } } });
  await openGuide(played, 'buffs');
  assert.equal(reward(played, COLD).checked, false);
});

test('RC16 a map and a campaign zone with nearly the same name are told apart', async (t) => {
  const page = await openPage(t, inZones('Hero', 80, 'Kingsmarch', 'Molten Vault'));
  assert.deepEqual(zone(page), ['Endgame Map', 'Molten Vault'], 'RC15 showed the zone of Act 3');
  assert.match(zoneText(page), /Gulzal/);
  assert.equal(furthestAct(page), 'Endgame');
  await logs(page, enter('The Molten Vault'));
  assert.deepEqual(zone(page), ['Act 3 · −60% res', 'The Molten Vault']);
  assert.match(zoneText(page), /Mektul/);
  // Names that differ only by the article still lead to the zone.
  await logs(page, enter('Grelwood'));
  assert.deepEqual(zone(page), ['Act 1 · −60% res', 'The Grelwood']);
  assert.deepEqual(progressOf(page, 'hero').visitedZones, ['Kingsmarch', 'Molten Vault', 'The Molten Vault', 'The Grelwood']);
});

test('RC16 a mission in Act 1 does not mark a character as endgame, and an old wrong mark is corrected', async (t) => {
  const page = await openPage(t, inZones('Hero', 6, 'Clearfell', 'Forest Outpost'));
  assert.deepEqual(zone(page), ['Act 1 · 0% res', 'Forest Outpost']);
  assert.equal(furthestAct(page), 'Act 1');

  const saved = (visitedZones) => ({ autoCharacter: { name: 'Hero', className: 'Sorceress', level: 20, furthestAct: 'Endgame' }, characterProgress: { hero: { visitedZones, checkedRewards: [] } } });
  const marked = await openPage(t, { ...inZones('Hero', 20, 'Keth'), config: saved(['Clearfell', 'Forest Outpost', 'Mawdun Quarry']) });
  assert.equal(furthestAct(marked), 'Act 2', 'RC15 kept "Endgame" for good');
  for (const map of ['Savannah', 'A Map Nobody Knows Yet']) {
    const veteran = await openPage(t, { ...inZones('Hero', 90, 'Keth'), config: saved(['Clearfell', map]) });
    assert.equal(furthestAct(veteran), 'Endgame', map);
  }
});

test('RC16 a new character with the name of a deleted one starts from the beginning', async (t) => {
  const page = await openPage(t, inZones('Hero', 90, 'Clearfell', 'Keth', 'The Ziggurat Refuge'));
  await openGuide(page, 'buffs');
  await tick(page, reward(page, COLD));
  await nextStep(page);
  assert.equal(furthestAct(page), 'Endgame', 'a visit to the Refuge establishes Endgame before the character is replaced');

  const later = (line) => line.replace('10:00:00', '11:30:00');
  await logs(page, [login(), enter('The Riverbank'), levelUp('Hero', 2)].flat().map(later));
  assert.equal(reward(page, COLD).checked, false, 'RC15 took over the rewards of the old one');
  assert.deepEqual(zone(page), ['Act 1 · 0% res', 'The Riverbank']);
  assert.doesNotMatch(zoneText(page), /Current Quest/);
  assert.equal(furthestAct(page), 'Act 1');
  const { visitedZones, checkedRewards, questProgressOrder, manualStepOrder } = progressOf(page, 'hero');
  assert.deepEqual([visitedZones, checkedRewards, questProgressOrder, manualStepOrder], [['The Riverbank'], [], 1, null]);

  // What the new one does from now on is its own, and another level does not start it over again.
  await tick(page, reward(page, SPIRIT));
  await logs(page, [enter('Clearfell Encampment'), levelUp('Hero', 3)].flat().map(later));
  assert.deepEqual(progressOf(page, 'hero').checkedRewards, ['a1_king_spirit']);
});

test('RC16 zones a character went through before its first level-up count for it, and for nobody else', async (t) => {
  const page = await openPage(t, inZones('Mage', 12, 'Ogham Village'));
  await logs(page, login(), enter('Clearfell Encampment'));
  await logs(page, enter('The Grelwood'));
  await logs(page, enter('The Red Vale'));
  await logs(page, levelUp('Hero', 5));
  assert.deepEqual(progressOf(page, 'hero').visitedZones, ['Clearfell Encampment', 'The Grelwood', 'The Red Vale'], 'RC15 kept only the last one');
  assert.deepEqual(progressOf(page, 'mage').visitedZones, ['Ogham Village']);
  // The guide knows that the obelisks come next, not the way there.
  await logs(page, enter('The Grelwood'));
  assert.match(zoneText(page), /Rust|Red Vale|Runed/);

  // The highest act counts, not the last one.
  await logs(page, login(), enter('Keth'));
  await logs(page, enter('Clearfell'));
  await logs(page, levelUp('Witch', 20));
  assert.equal(furthestAct(page), 'Act 2');
});

test('RC16 the guide follows the zone the player was in last', async (t) => {
  const page = await openPage(t, inZones('Hero', 30, 'Mastodon Badlands', 'Keth', 'Mastodon Badlands'));
  assert.deepEqual(progressOf(page, 'hero').visitedZones, ['Keth', 'Mastodon Badlands']);
  await logs(page, enter('Keth'));
  assert.deepEqual(progressOf(page, 'hero').visitedZones, ['Mastodon Badlands', 'Keth']);
  await logs(page, enter('The Ardura Caravan'));
  assert.match(zoneText(page), /Keth|Lost City/, 'Keth is the branch that is being played');
  await logs(page, enter('Mastodon Badlands'));
  await logs(page, enter('The Ardura Caravan'));
  assert.match(zoneText(page), /Mastodon|Bone Pits/, 'RC15 forgot that the player went back');
});

test('RC16 a level-up does not change which branch of an act the player was in last', async (t) => {
  const page = await openPage(t, inZones('Hero', 30, 'Mastodon Badlands'));
  for (const name of ['Keth', 'Mastodon Badlands']) await logs(page, enter(name));
  await logs(page, levelUp('Hero', 31));
  assert.deepEqual(progressOf(page, 'hero').visitedZones, ['Keth', 'Mastodon Badlands']);
  await logs(page, enter('The Ardura Caravan'));
  assert.match(zoneText(page), /Current Quest \(Act 2 · (?:Mastodon|The Bone)/);
});

test('RC16 finishing the last campaign step by hand leads on into the endgame', async (t) => {
  const page = await openPage(t, inZones('Hero', 64, 'Domain of the Beast', 'Nexus of Nightmare'));
  await nextStep(page);
  const [told] = page.toasts.slice(-1);
  await logs(page, enter('The Ziggurat Refuge'));
  assert.doesNotMatch(zoneText(page), /Nexus of Nightmare/, 'RC15 sent the player back to the dead boss');
  assert.deepEqual(told, ['Campaign Complete', 'The guide now follows the zones you enter.']);
  await logs(page, enter('Savannah'));
  assert.equal(zone(page)[1], 'Savannah');
  assert.doesNotMatch(zoneText(page), /Nexus of Nightmare/);

  // A step back is still possible, and so is going on again.
  await page.click('zone-step-prev-btn');
  assert.equal(page.toasts.at(-1)[0], 'Quest Step Updated');
  await nextStep(page);
  await nextStep(page);
  assert.equal(page.toasts.at(-1)[0], 'Campaign Complete');
});

/** GitHub has a newer guide in which the zone has this objective. */
function newerGuide(t, zoneName, objective) {
  const guide = structuredClone(require('../kb/campaign_zones.json'));
  guide.zones.find((z) => z.name === zoneName).requiredObjective = objective;
  const realFetch = globalThis.fetch;
  const site = { isUp: false };
  t.mock.method(globalThis, 'fetch', async (address, options) => {
    if (new URL(address).hostname === '127.0.0.1') return realFetch(address, options);
    if (/campaign_zones\.json/.test(address)) return site.isUp ? Response.json(guide) : new Response('', { status: 404 });
    throw new TypeError('fetch failed');
  });
  return site;
}

test('RC16 a guide update is shown for the zone the player is in', async (t) => {
  const site = newerGuide(t, 'Clearfell', 'Beat Beira in her new camp.');
  const page = await openPage(t, inZones('Hero', 3, 'Clearfell'));
  assert.doesNotMatch(zoneText(page), /new camp/);
  await page.receive('overlay:open-drawer', { tab: 'guide' });
  site.isUp = true;
  await page.click('guide-sync-btn');
  assert.match(zoneText(page), /Beat Beira in her new camp\./, 'RC15 showed the old text until the next zone');
  assert.equal(page.toasts.at(-1)[0], 'PoE2 Guide Updated!');
  site.isUp = false;
  await page.click('guide-sync-btn');
  assert.equal(page.toasts.at(-1)[0], 'PoE2 Guide Not Updated');
  assert.match(zoneText(page), /new camp/, 'The one it has stays in use');
});

test('RC16 a zone whose guide could not be loaded replaces the last zone at once and is completed later', async (t) => {
  const page = await openPage(t, inZones('Hero', 3, 'Clearfell'));
  const notes = () => page.sent('GET /api/kb/zone').length;
  page.answer('GET /api/kb/zone', httpStatus(500, { error: 'busy' }));
  await logs(page, enter('The Grelwood'));
  assert.deepEqual(zone(page), ['Act 1 · 0% res', 'The Grelwood'], 'RC15 stayed with Clearfell');
  assert.deepEqual(progressOf(page, 'hero').visitedZones, ['Clearfell', 'The Grelwood']);
  const asked = notes();
  await page.advance(5000);
  assert.ok(notes() > asked);
  page.answer('GET /api/kb/zone', { zone: 'The Grelwood', campaignGuide: { name: 'The Grelwood', act: 1, requiredObjective: 'Find the tree.' }, entries: [{ heading: 'My note about the tree' }] });
  await page.advance(5000);
  assert.match(zoneText(page), /Find the tree\..*My note about the tree/);
  const answered = notes();
  await page.advance(30_000);
  assert.equal(notes(), answered, 'It is not asked for again');

  // A late answer about the zone before does not replace the one the player is in.
  const held = page.hold('GET /api/kb/zone');
  await logs(page, enter('The Red Vale'));
  await logs(page, enter('Clearfell'));
  await held[1].answer({ zone: 'Clearfell', campaignGuide: null, entries: [] });
  await held[0].fail(new TypeError('Failed to fetch'));
  await page.advance(20_000);
  assert.equal(zone(page)[1], 'Clearfell');
});

test('RC16 a Zone Guide that was opened in town stays open at the next hotkey', async (t) => {
  const page = await openPage(t, { ...inZones('Hero', 5, 'Clearfell'), config: { zoneGuideOptions: { autoMinimizeInTown: true } } });
  assert.equal(isMinimized(page), false);
  await logs(page, enter('Clearfell Encampment'));
  assert.equal(isMinimized(page), true);
  await pressHotkey(page, 'Alt+Z');
  assert.equal(isMinimized(page), false);
  await pressHotkey(page, 'Alt+Q');
  assert.equal(page.visible('modal-shell'), true);
  assert.equal(isMinimized(page), false, 'RC15 closed it again');
  await logs(page, enter('Clearfell'));
  await logs(page, enter('Clearfell Encampment'));
  assert.equal(isMinimized(page), false, 'Town remembers that the player expanded it');
  assert.equal(page.app.readConfig().zoneGuideOptions.townMinimized, false);
  assert.equal(page.app.readConfig().zoneGuideOptions.zoneMinimized, false);
});

test('RC16 the Zone Guide is minimized in town also if a hotkey is pressed on arrival', async (t) => {
  const page = await openPage(t, { ...inZones('Hero', 5, 'Clearfell'), config: { zoneGuideOptions: { autoMinimizeInTown: true } } });
  const arrive = async (name) => {
    const held = page.hold('GET /api/kb/zone');
    await logs(page, enter(name));
    await pressHotkey(page, 'Alt+Q');
    held.stop();
    for (const answer of held) await answer.go();
  };
  await arrive('Clearfell Encampment');
  assert.equal(isMinimized(page), true, 'in town');
  await arrive('Clearfell');
  assert.equal(isMinimized(page), false, 'outside');
});

test('RC16 a list in the PoE2 Guide works for the character it shows', async (t) => {
  const page = await openPage(t, inZones('Hero', 20, 'Clearfell'));
  await openGuide(page, 'buffs');
  const heros = reward(page, COLD);
  await logs(page, login(), enter('Clearfell'));
  // The log has not named the next character yet, and Hero's list is still on screen.
  assert.equal(page.visible('guide-accordion'), true);
  await tick(page, heros);
  assert.deepEqual(progressOf(page, 'hero').checkedRewards, ['a1_beira_cold']);

  await logs(page, levelUp('Mage', 5));
  assert.equal(reward(page, COLD).checked, false, 'RC15 left the list of Hero on screen');
  await tick(page, reward(page, SPIRIT));
  assert.deepEqual([progressOf(page, 'hero').checkedRewards, progressOf(page, 'mage').checkedRewards], [['a1_beira_cold'], ['a1_king_spirit']]);

  await page.click('.guide-subtab-btn[data-guide-sub="verisium"]');
  const rune = page.all('#guide-accordion input').find((box) => box.type === 'checkbox');
  await tick(page, rune);
  const scopes = page.app.readConfig().verisiumProgressByScope;
  assert.deepEqual(Object.keys(scopes).filter((scope) => Object.keys(scopes[scope]).length).map((scope) => scope.split('|')[1]), ['mage']);
});

test('RC16 ticking a box in the PoE2 Guide leaves the open sections open', async (t) => {
  const page = await openPage(t, inZones('Hero', 20, 'Clearfell'));
  await openGuide(page, 'zones');
  const section = (title) => page.all('#guide-accordion details').find((el) => el.querySelector('summary').textContent.includes(title));
  const [act, inner, other] = ['Act 1', 'Freythorn', 'Act 2'];
  assert.equal(section(act).open && section(inner).open, false);
  section(act).open = true;
  section(inner).open = true;
  await tick(page, reward(page, SPIRIT));
  assert.equal(reward(page, SPIRIT).checked, true);
  assert.deepEqual([section(act).open, section(inner).open, section(other).open], [true, true, false], 'RC15 closed the section');
  await logs(page, enter('The Grelwood'), levelUp('Hero', 21));
  assert.deepEqual([section(act).open, section(inner).open], [true, true], 'What the log reports does not close it either');
});

// ------------------------------------------------------------------------------------------------------------
// Trade whispers and the HUD
// ------------------------------------------------------------------------------------------------------------
const wantsToBuy = (sender, item) => logLine(`@From ${sender}: Hi, I would like to buy your ${item} listed for 15 exalted in Standard (stash tab "Sell 1"; position: left 3, top 4)`);
const says = (sender, words) => logLine(`@From ${sender}: ${words}`);
const whisperBar = (page) => [page.text('whisper-sender'), page.text('whisper-waiting')];
const moveMouse = (page, target, type) => { page.el(target).dispatch(type, { bubbles: false }); };

test('RC16 a new whisper waits until the buyer on screen is done', async (t) => {
  const page = await openPage(t, inZones('Hero', 80, 'Savannah'));
  await logs(page, wantsToBuy('BuyerOne', 'Doom Loop'));
  await logs(page, says('Friend', 'hello there'), wantsToBuy('BuyerTwo', 'Dread Path'));
  assert.deepEqual(whisperBar(page), ['BuyerOne', '· 2 more waiting'], 'RC15 put the newest one under the mouse');
  const invite = () => page.click(page.all('#whisper-actions button')[0]);
  await invite();
  assert.deepEqual(page.sent('overlay:chat-command'), ['/invite BuyerOne']);

  // The same whisper once more is not another buyer.
  await logs(page, wantsToBuy('BuyerTwo', 'Dread Path'), wantsToBuy('BuyerOne', 'Doom Loop'));
  assert.deepEqual(whisperBar(page), ['BuyerOne', '· 2 more waiting']);
  await page.click('whisper-close-btn');
  assert.deepEqual(whisperBar(page), ['BuyerTwo', '· 1 more waiting'], 'Buyers come before small talk');
  await invite();
  assert.equal(page.sent('overlay:chat-command').at(-1), '/invite BuyerTwo');
  await page.click('whisper-close-btn');
  assert.deepEqual(whisperBar(page), ['Friend', '']);
  await logs(page, wantsToBuy('BuyerThree', 'Doom Loop'));
  assert.equal(whisperBar(page)[0], 'BuyerThree', 'Small talk gives way to a buyer');
  await page.click('whisper-close-btn');
  assert.equal(page.visible('widget-whisperBar'), false);
});

test('RC16 a waiting whisper takes over when the time of the first one is up, but not under the mouse and not after minutes', async (t) => {
  const page = await openPage(t, inZones('Hero', 80, 'Savannah'));
  await logs(page, wantsToBuy('BuyerOne', 'Doom Loop'), wantsToBuy('BuyerTwo', 'Dread Path'));
  moveMouse(page, 'widget-whisperBar', 'mouseenter');
  await page.advance(50_000);
  assert.equal(whisperBar(page)[0], 'BuyerOne');
  moveMouse(page, 'widget-whisperBar', 'mouseleave');
  await page.advance(2000);
  assert.deepEqual(whisperBar(page), ['BuyerTwo', '']);

  await logs(page, wantsToBuy('BuyerThree', 'Doom Loop'));
  page.evaluate('{ const now = Date.now; Date.now = () => now() + 6 * 60_000; }');
  await page.click('whisper-close-btn');
  assert.equal(page.visible('widget-whisperBar'), false, 'BuyerThree has given up');
});

test('RC16 the whisper bar does not stay behind when its time ends while the HUD is being moved', async (t) => {
  const page = await openPage(t, inZones('Hero', 80, 'Savannah'));
  await logs(page, wantsToBuy('BuyerOne', 'Doom Loop'));
  await pressHotkey(page, 'Alt+L');
  assert.equal(whisperBar(page)[0], 'BuyerOne');
  await page.advance(46_000);
  assert.equal(page.visible('widget-whisperBar'), true, 'It can still be moved');
  const [shown] = whisperBar(page);
  await pressHotkey(page, 'Alt+L');
  assert.equal(page.visible('widget-whisperBar'), false, 'RC15 left the bar on screen');
  assert.equal(shown, 'ExileBuyer', 'Only an example was left to move');

  // A whisper that is still current stays after the HUD was moved.
  await logs(page, wantsToBuy('BuyerTwo', 'Dread Path'));
  await pressHotkey(page, 'Alt+L');
  await page.advance(1000);
  await pressHotkey(page, 'Alt+L');
  assert.equal(whisperBar(page)[0], 'BuyerTwo');
  await page.advance(46_000);
  assert.equal(page.visible('widget-whisperBar'), false);
});

/** Drags with the mouse in HUD edit mode. The page model has no layout, so the test says how big the widget is. */
async function drag(page, widget, handle, { width, height }, [dx, dy]) {
  const el = page.el(widget);
  const px = (value) => Number.parseFloat(value) || 0;
  el.getBoundingClientRect = () => {
    const [left, top] = [px(el.style.left), px(el.style.top)];
    return { left, top, width, height, right: left + width, bottom: top + height };
  };
  el.scrollHeight = height;
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => Math.min(height, px(el.style.maxHeight) || height) });
  const grip = el.querySelector(handle);
  grip.dispatch('mousedown', { clientX: 100, clientY: 100 });
  grip.dispatch('mousemove', { clientX: 100 + dx, clientY: 100 + dy });
  grip.dispatch('mouseup', { clientX: 100 + dx, clientY: 100 + dy });
  await page.idle();
}
const hudBox = (page, name) => page.app.readConfig().hudLayout[name];

test('RC16 moving the notification area keeps its size, also when an earlier version had shrunk it', async (t) => {
  const page = await openPage(t, inZones('Hero', 80, 'Savannah'));
  const stack = () => page.el('widget-toastStack').style;
  await pressHotkey(page, 'Alt+L');
  const before = { left: Number.parseFloat(stack().left), maxHeight: stack().maxHeight };
  await drag(page, 'widget-toastStack', '.drag-handle', { width: 200, height: 40 }, [-60, -40]);
  await pressHotkey(page, 'Alt+L');
  assert.deepEqual([stack().maxHeight, stack().left], [before.maxHeight, `${before.left - 60}px`], 'RC15 made it 40 px high');
  assert.deepEqual([hudBox(page, 'toastStack').height, hudBox(page, 'toastStack').width], [150, 360]);

  const old = await openPage(t, { config: { hudLayout: { toastStack: { x: 900, y: 500, width: 360, height: 42, visible: true } } } });
  assert.equal(old.el('widget-toastStack').style.maxHeight, '150px');
});

test('RC16 the Zone Guide keeps the height the player gave it', async (t) => {
  const page = await openPage(t, inZones('Hero', 80, 'Savannah'));
  const guide = () => page.el('widget-zoneGuide').style;
  assert.equal(guide().maxHeight, 'none');
  await pressHotkey(page, 'Alt+L');
  await drag(page, 'widget-zoneGuide', '.resize-handle', { width: 375, height: 300 }, [40, 2]);
  assert.deepEqual([guide().width, guide().maxHeight], ['415px', 'none'], 'Only the width was changed');
  await drag(page, 'widget-zoneGuide', '.resize-handle', { width: 415, height: 300 }, [0, 12]);
  assert.equal(guide().maxHeight, 'none', 'Making it larger must not cut off the guide of a zone with more text');
  await drag(page, 'widget-zoneGuide', '.resize-handle', { width: 415, height: 300 }, [0, -100]);
  await pressHotkey(page, 'Alt+L');
  await logs(page, enter('Clearfell'));
  assert.deepEqual([guide().width, guide().maxHeight], ['415px', '200px'], 'RC15 forgot the height');

  const next = await openPage(t, { config: { hudLayout: page.app.readConfig().hudLayout } });
  assert.equal(next.el('widget-zoneGuide').style.maxHeight, '200px');
  await pressHotkey(next, 'Alt+L');
  await next.click('hud-reset-btn');
  assert.equal(next.el('widget-zoneGuide').style.maxHeight, 'none');
});

test('RC16 a minimized Zone Guide opens for moving and is minimized again afterwards', async (t) => {
  const page = await openPage(t, inZones('Hero', 80, 'Savannah'));
  const guide = () => page.el('widget-zoneGuide').style;
  await pressHotkey(page, 'Alt+Z');
  assert.deepEqual([isMinimized(page), guide().width], [true, '24px']);
  const at = hudBox(page, 'zoneGuide');
  await pressHotkey(page, 'Alt+L');
  assert.deepEqual([isMinimized(page), guide().width, guide().left], [false, '375px', `${at.x}px`], 'RC15 left the 24 px tab');
  await drag(page, 'widget-zoneGuide', '.drag-handle', { width: 375, height: 300 }, [200, 50]);
  await pressHotkey(page, 'Alt+L');
  assert.deepEqual([isMinimized(page), guide().width], [true, '24px']);
  await pressHotkey(page, 'Alt+Z');
  assert.deepEqual([isMinimized(page), guide().width, guide().left], [false, '375px', `${at.x + 200}px`]);
});

// ------------------------------------------------------------------------------------------------------------
// Regex Creator, feedback and the diagnostic log
// ------------------------------------------------------------------------------------------------------------
const dangerFilters = (page) => page.app.readConfig().dangerFilters;
const FAVORITE = { name: 'No regen', regex: '"!cannot reg|less rec"' };
/** Opens the drop-downs above an option and clicks one of its two buttons. */
async function pick(page, token, button) {
  const row = page.all('.rx-option-row').find((el) => el.querySelector('code').textContent === token);
  for (let el = row.parentNode; el.id !== 'regex-catalog-accordion'; el = el.parentNode) if (el.tagName === 'DETAILS') el.open = true;
  await page.click(row.querySelector(button));
}
const favoriteButtons = (page) => page.all('#regex-saved-list button').filter((btn) => btn.textContent.startsWith('★ '));
const favorites = (page) => favoriteButtons(page).map((btn) => btn.textContent.replace('★ ', ''));
const openFavorite = (page, name) => page.click(favoriteButtons(page).find((btn) => btn.textContent === `★ ${name}`));
async function saveDanger(page, name) {
  await page.type('regex-custom-name', name);
  await page.click('regex-save-danger-btn');
}
const openRegex = async (t, config) => {
  const page = await openPage(t, { config });
  await page.receive('overlay:open-drawer', { tab: 'regex' });
  return page;
};

test('RC16 a stash favorite is saved as the danger filter that is on screen', async (t) => {
  const { regex, name } = FAVORITE;
  const page = await openRegex(t, { savedRegexes: [FAVORITE, { name: 'Boots', regex: '"30% inc.*mov|spirit" "!chaos"' }, { name: 'Odd', regex: 'ilvl: (8[0-3])' }] });
  const [token] = page.all('.rx-option-row').map((row) => row.querySelector('code').textContent).filter((text) => !regex.includes(text));
  await pick(page, token, '.btn-add-exc');
  await openFavorite(page, name);
  assert.equal(page.el('regex-output').value, regex);
  const chips = page.text('regex-active-chips');
  await saveDanger(page, 'Mine');
  assert.deepEqual(dangerFilters(page).at(-1).rules, ['cannot reg', 'less rec'], 'RC15 saved the mod that was picked before');
  assert.match(chips, /cannot reg.*less rec/);
  assert.equal(page.app.readConfig().activeDangerFilterId, dangerFilters(page).at(-1).id);

  await openFavorite(page, 'Boots');
  assert.equal(page.el('regex-output').value, '"30% inc.*mov|spirit" "!chaos"');
  await saveDanger(page, 'Second');
  assert.deepEqual(dangerFilters(page).at(-1).rules, ['chaos']);

  // A regex that the builder cannot take apart must not save the picks of the one before.
  await openFavorite(page, 'Odd');
  assert.equal(page.el('regex-output').value, 'ilvl: (8[0-3])');
  await saveDanger(page, 'Third');
  assert.deepEqual([dangerFilters(page).some((f) => f.name === 'Third'), page.toasts.at(-1)[0]], [false, 'Add Mods First']);
});

test('RC16 an eleventh stash favorite does not push out the oldest one', async (t) => {
  const ten = Array.from({ length: 10 }, (_, i) => ({ name: `Favorite ${i + 1}`, regex: `"mod ${i + 1}"` }));
  const page = await openRegex(t, { savedRegexes: ten });
  await openFavorite(page, 'Favorite 3');
  await page.type('regex-custom-name', 'One too many');
  await page.click('regex-save-btn');
  assert.deepEqual(favorites(page), ten.map(({ name }) => name), 'RC15 threw out the first one');
  assert.equal(page.toasts.at(-1)[0], 'Favorites Are Full');
  assert.equal(page.el('regex-custom-name').value, 'One too many');

  await page.click(page.all('#regex-saved-list .regex-saved-remove')[4]);
  await page.click('regex-save-btn');
  assert.deepEqual(page.app.readConfig().savedRegexes.map(({ name }) => name), [1, 2, 3, 4, 6, 7, 8, 9, 10].map((i) => `Favorite ${i}`).concat('One too many'));
});

async function openReport(page) {
  await page.receive('overlay:open-drawer', { tab: 'settings' });
  await page.click('settings-report-bug-btn');
}
const REPORT = 'feedback-review-body-input';

test('RC16 a bug report is not lost when the web page does not open', async (t) => {
  const page = await openPage(t);
  let isWorking = false;
  page.app.onOpenExternal = () => { if (!isWorking) throw new Error('No browser'); };
  await openReport(page);
  await page.type(REPORT, 'The guide shows the wrong zone.');
  await page.click('feedback-review-confirm-btn');
  assert.equal(page.visible('feedback-review-modal'), true, 'RC15 closed it');
  assert.equal(page.toasts.at(-1)[0], 'Web Page Not Opened');
  assert.equal(page.el(REPORT).value, 'The guide shows the wrong zone.');

  // Closing the window keeps the text, too.
  await page.click('feedback-review-close-btn');
  await page.click('settings-report-bug-btn');
  assert.equal(page.el(REPORT).value, 'The guide shows the wrong zone.');
  isWorking = true;
  await page.click('feedback-review-confirm-btn');
  assert.equal(page.visible('feedback-review-modal'), false);
  assert.match(decodeURIComponent(page.app.opened.at(-1)), /issues\/new\?title=.*The guide shows the wrong zone\./);
  await page.click('settings-report-bug-btn');
  assert.match(page.el(REPORT).value, /Describe the issue/, 'The next report starts empty');
});

test('RC16 a report that is too long for a link is copied for the player', async (t) => {
  const page = await openPage(t);
  await openReport(page);
  const long = `It happened again. ${'line of a log\n'.repeat(600)}The end.`;
  await page.type(REPORT, long);
  await page.click('feedback-review-confirm-btn');
  const url = page.app.opened.at(-1);
  assert.ok(url.length <= 2000, `RC15 handed Windows a link of ${url.length} characters`);
  assert.match(decodeURIComponent(url), /press Ctrl\+V/);
  assert.equal((await page.app.clipboard.api.readText()).trim(), long);

  // Without the copy the page would ask for a paste of something else.
  page.app.clipboard.api.writeText = async () => { throw new Error('busy'); };
  page.answer('overlay:copy-clipboard', false);
  await page.click('settings-report-bug-btn');
  await page.type(REPORT, long);
  const { length } = page.app.opened;
  await page.click('feedback-review-confirm-btn');
  assert.deepEqual([page.app.opened.length, page.visible('feedback-review-modal'), page.el(REPORT).value], [length, true, long]);
});

test('RC16 the diagnostic log has no part of a character name from an error message', async (t) => {
  const page = await openPage(t, inZones('Zorblaxiana', 80, 'Savannah'));
  const fail = (type, init) => page.evaluate('document').defaultView.dispatch(type, init);
  // Wherever the text is cut, the name is taken out first.
  for (let before = 225; before < 240; before += 1) {
    fail('unhandledrejection', { reason: new Error(`${'x '.repeat(before / 2).padEnd(before, '.')}Zorblaxiana could not be read`) });
    fail('error', { message: `${'y '.repeat(before / 2).padEnd(before, '.')}Zorblaxiana could not be read`, filename: 'app.js', lineno: 1 });
  }
  await page.idle();
  await page.receive('overlay:open-drawer', { tab: 'settings' });
  await page.click('settings-diag-preview-btn');
  const log = page.text('settings-diag-preview');
  assert.match(log, /window:unhandledrejection/);
  assert.match(log, /window:error/);
  assert.doesNotMatch(log, /Zor/i, 'RC15 left the beginning of the name');
});

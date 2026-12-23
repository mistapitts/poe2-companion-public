'use strict';

// Progress that has to stay with the character it belongs to, and dictation that the player corrects.

const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/isolated-env');

const { enter, levelUp, logText, login, openPage, savedBuild } = require('./helpers/renderer-page');

const logs = (page, ...lines) => page.app.gameLogs(...lines).then(() => page.idle());
const at = (time, ...lines) => lines.flat().map((line) => line.replace('10:00:00', time));
async function openGuide(page, subTab) {
  await page.receive('overlay:open-drawer', { tab: 'guide' });
  await page.click(`.guide-subtab-btn[data-guide-sub="${subTab}"]`);
}
/** The checkbox of a permanent reward. */
const reward = (page, words) => page.all('#guide-accordion input').find((box) => box.type === 'checkbox' && box.parentNode.textContent.includes(words));
const COLD = 'Permanent Cold Resistance';
const SPIRIT = 'Permanent Maximum Spirit';

test('RC16 a new character with a used name starts from the beginning, also when it passed the old level while the app was closed', async (t) => {
  const config = {
    autoCharacter: { name: 'Hero', level: 12 },
    characterLevels: { hero: { level: 12, at: '2026/12/22 10:00:00' } },
    characterProgress: { hero: { visitedZones: ['Hunting Grounds'], checkedRewards: ['a1_beira_cold'] } },
  };
  const old = [login(), enter('Hunting Grounds'), levelUp('Hero', 11), levelUp('Hero', 12)].flat();
  const isKept = async (page) => { await openGuide(page, 'buffs'); return reward(page, COLD).checked; };

  const passed = at('11:30:00', login(), enter('The Riverbank'), levelUp('Hero', 2), levelUp('Hero', 14));
  assert.equal(await isKept(await openPage(t, { config, clientLog: logText(old, passed) })), false);

  // The log names nobody at the start, or somebody else.
  for (const last of [at('11:40:00', login(), enter('Clearfell')), at('11:40:00', login(), levelUp('Mage', 40))]) {
    const page = await openPage(t, { config, clientLog: logText(old, passed, last) });
    await logs(page, at('11:50:00', login(), enter('Clearfell'), levelUp('Hero', 15)));
    assert.equal(await isKept(page), false);
    assert.deepEqual(page.app.readConfig().archivedProgress.map(({ name, level }) => [name, level]), [['hero', 12]]);
  }

  const goesOn = at('11:30:00', login(), levelUp('Hero', 13), levelUp('Hero', 14));
  assert.equal(await isKept(await openPage(t, { config, clientLog: logText(old, goesOn) })), true, 'The same character keeps everything');
});

test('RC16 what a player without a game log ticked in an earlier version is still ticked beside the rewards from PoB2', async (t) => {
  const entry = (more) => ({ visitedZones: [], manualStepOrder: null, checkedRewards: [], uncheckedRewards: [], rewardSources: {}, ...more });
  const fromPob = entry({ checkedRewards: ['a1_king_spirit', 'a2_kabala_sp'], rewardSources: { a1_king_spirit: 'pob2', a2_kabala_sp: 'pob2' } });
  const byHand = entry({ checkedRewards: ['a1_beira_cold'], uncheckedRewards: ['a2_kabala_sp'], rewardSources: { a1_beira_cold: 'manual' } });
  const page = await openPage(t, { builds: [savedBuild('Hero')], config: { characterProgress: { default: byHand, hero: fromPob } } });
  await openGuide(page, 'buffs');
  assert.deepEqual([reward(page, COLD).checked, reward(page, SPIRIT).checked], [true, true]);

  // From the first change on, the list belongs to this build alone.
  const cold = reward(page, COLD);
  cold.checked = false;
  cold.dispatch('change');
  await page.idle();
  assert.equal(reward(page, COLD).checked, false);
  const { hero, default: unnamed } = page.app.readConfig().characterProgress;
  assert.deepEqual([hero.checkedRewards, hero.uncheckedRewards.sort()], [['a1_king_spirit'], ['a1_beira_cold', 'a2_kabala_sp']]);
  assert.deepEqual(unnamed, byHand);

  // A build whose player has ticked something keeps its own list.
  const own = await openPage(t, { builds: [savedBuild('Hero')], config: { characterProgress: { default: byHand, hero: { ...fromPob, rewardSources: { a1_king_spirit: 'manual', a2_kabala_sp: 'pob2' } } } } });
  await openGuide(own, 'buffs');
  assert.deepEqual([reward(own, COLD).checked, reward(own, SPIRIT).checked], [false, true]);
});

test('RC16 correcting live dictation keeps every word once, also a single word and a number that became shorter', async (t) => {
  for (const [first, typed, final, wanted] of [
    ['I have twenty five', 'I have 25', 'I have 25 Divine Orbs', 'I have 25 Divine Orbs'],
    ['who drops head hunter', 'who drops Headhunter', 'Who drops Headhunter, in act two', 'who drops Headhunter in act two'],
    ['Head', 'Mageblood', 'Headhunter', 'Mageblood'],
    ['fi', '5', 'five', '5'],
    ['five', '5', 'Five.', '5'],
    ['Head', 'Head', 'Headhunter', 'Headhunter'],
    ['我有五', '我有5', '我有五个神圣石', '我有5个神圣石'],
  ]) {
    const page = await openPage(t, {
      settings: { aiMode: 'api', aiProvider: 'openrouter', apiKey: 'test-key-for-a-fake-provider' },
      config: { jitSeen: { screenCapture: true, voiceDictation: true } },
      answers: { 'POST /api/transcribe/realtime-token': { ok: true, clientSecret: 'a-short-lived-key' }, 'POST https://api.openai.com/v1/realtime/calls': 'v=0' },
    });
    await page.receive('overlay:open-drawer', { tab: 'ask' });
    await page.click('mic-btn');
    await page.advance(3000);
    const hear = async (type, more) => { page.calls.at(-1).hear({ type, item_id: 'one', ...more }); await page.idle(); };
    await hear('input_audio_buffer.committed');
    await hear('conversation.item.input_audio_transcription.delta', { delta: first });
    await page.type('ask-input', typed);
    await hear('conversation.item.input_audio_transcription.completed', { transcript: final });
    assert.equal(page.el('ask-input').value, wanted, final);
    page.close();
  }
});

test('RC16 a scan of the log that was started for the earlier character of that name ticks nothing for the new one', async (t) => {
  const page = await openPage(t, { clientLog: logText(login(), enter('Hunting Grounds'), levelUp('Hero', 90)) });
  await openGuide(page, 'verisium');
  const button = () => page.all('#guide-accordion button').find((el) => /Auto-Detect/.test(el.textContent));
  const found = await page.app.invoke('verisium:scan-log', { characterName: 'Hero' });
  assert.deepEqual(Object.keys(found.detected), ['v_a1_hunting_grounds']);
  const scan = page.hold('verisium:scan-log');
  await page.click(button());
  await logs(page, at('11:30:00', login(), enter('The Riverbank'), levelUp('Hero', 2)));
  await scan[0].answer(found);
  scan.stop();
  const runes = () => Object.values(page.app.readConfig().verisiumProgressByScope).flatMap(Object.keys);
  assert.deepEqual(runes(), []);
  assert.match(page.toasts.at(-1).join(' '), /new character meanwhile.*Scan it again/);

  await logs(page, at('11:40:00', enter('Hunting Grounds'), levelUp('Hero', 3)));
  await page.click(button());
  assert.deepEqual(runes(), ['v_a1_hunting_grounds'], 'What the new one finds counts');
});

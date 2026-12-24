'use strict';

// Fixes that were made side by side, together: inputs that worked before them have to keep working.

const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/isolated-env');

const { enter, levelUp, logText, login, openHero, openPage } = require('./helpers/renderer-page');

const at = (time, ...lines) => lines.flat().map((line) => line.replace('10:00:00', time));

test('RC16 a character that gained several levels in one login keeps its progress after the update from an earlier version', async (t) => {
  // Those versions kept the time of the first level-up of a login, and the level of the last one.
  const progress = { visitedZones: ['Hunting Grounds'], checkedRewards: ['a1_beira_cold'], rewardSources: { a1_beira_cold: 'manual' } };
  const config = {
    autoCharacter: { name: 'Hero', className: 'Sorceress', level: 40 },
    creditsBefore: { name: 'hero', at: '2026/12/22 10:05:00', progress, verisium: {} },
    characterProgress: { hero: progress },
  };
  const played = [at('10:01:00', login(), enter('Clearfell')), ...[31, 35, 39, 40].map((level, i) => at(`10:${i + 1}5:00`.replace('10:15', '10:05'), levelUp('Hero', level)))];
  const isKept = (page) => {
    const { characterProgress, archivedProgress } = page.app.readConfig();
    return Boolean(characterProgress.hero?.checkedRewards.includes('a1_beira_cold')) && !archivedProgress?.length;
  };
  assert.equal(isKept(await openPage(t, { config, clientLog: logText(...played) })), true);

  // Another character was played last, and the first one goes on later.
  const page = await openPage(t, { config, clientLog: logText(...played, at('11:00:00', login(), levelUp('Mage', 20))) });
  await page.app.gameLogs(...at('11:30:00', login(), enter('Clearfell'), levelUp('Hero', 41)));
  await page.idle();
  assert.equal(isKept(page), true);
});

test('RC16 listings that the purchase type filter brings to the top are tested too when it was changed during a new plan that failed', async (t) => {
  const liveListings = Array.from({ length: 8 }, (_, i) => ({
    id: `Red ${i}`, itemName: `Red ${i}`, priceText: '5 exalted', isInstantBuyout: i % 2 === 0, tradeUrl: 'https://www.pathofexile.com/trade2',
    explicitMods: ['+50 to maximum Life'], rawItemText: `Rarity: RARE\nRed ${i}\nIron Crown`,
  }));
  const plan = { ok: true, plan: { summary: 'A plan', recommendedOption: 'A', shoppingOptions: { A: { title: 'Crowns', items: [{ slot: 'Helmet', title: 'Crown', liveListings }] } } } };
  const page = await openHero(t, { subTab: 'shopper', answers: { 'POST /api/build/advise': plan, 'pob:engine-simulate-item': { ok: true, dpsDeltaPct: 11, ehpDeltaPct: 1 } } });
  await page.click('build-generate-btn');
  assert.equal(page.sent('pob:engine-simulate-item').length, 3);

  const asking = page.hold('POST /api/build/advise');
  await page.click('build-generate-btn');
  await page.choose('build-trade-mode-select', 'instant');
  await asking[0].fail(new Error('The provider is busy'));
  assert.deepEqual(page.all('.listing-sim-slot').slice(0, 3).map((slot) => /\+11% DPS/.test(slot.textContent)), [true, true, true]);
  assert.equal(page.sent('pob:engine-simulate-item').length, 4, 'What is tested already is not tested again');
});

test('RC16 words that the player deleted at the end of live dictation do not come back with the capitals and punctuation of the final text', async (t) => {
  for (const [first, typed, final, wanted] of [
    ['take the ring off', 'take the ring', 'Take the ring off.', 'take the ring'],
    ['take the ring off', 'take the', 'Take the ring off, and sell it.', 'take the and sell it.'],
    ['use the belt or the ring', 'use the', 'Use the belt or the ring now.', 'use the now.'],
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

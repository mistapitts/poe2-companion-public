'use strict';

// What is still running for one build, plan or question when the player moves on to another one.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const isolated = require('./helpers/isolated-env');

const { createLocalHubServer } = require('../hub/server');
const { WITH_AI, enter, httpStatus, levelUp, login, openHero, openPage, savedBuild } = require('./helpers/renderer-page');

const AS_ALT = [login(), enter('Clearfell Encampment'), levelUp('Alt', 11)];
const HERO_AND_ALT = () => [savedBuild('Alt', { helmet: 'Alt Crown' }), savedBuild('Hero')];

async function until(isTrue, what) {
  for (const deadline = Date.now() + 5000; !isTrue();) {
    if (Date.now() > deadline) throw new Error(`Still waiting for ${what}`);
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  }
}

test('RC14 P2 the hub stops asking AI models when a coach question is taken back', async (t) => {
  const asked = [];
  const { server } = createLocalHubServer({
    dataDir: fs.mkdtempSync(path.join(isolated.root, 'coach-hub-')),
    watchAnswers: false,
    tradeClient: {},
    currencyClient: {},
    // A model that is still thinking.
    fetchImpl: (_url, { body, signal }) => new Promise((_resolve, reject) => {
      asked.push({ model: JSON.parse(body).model, signal });
      signal.addEventListener('abort', () => reject(signal.reason));
    }),
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const post = (route, body, signal) => fetch(`http://127.0.0.1:${server.address().port}${route}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
  });
  assert.equal((await post('/api/settings', WITH_AI)).status, 200);

  const slots = ['arbiter', 'first', 'second'].map((model) => ({ provider: 'openrouter', model }));
  for (const [settings, models] of [
    [{}, 1],
    [{ useCouncil: true, councilSlotCount: 3, councilArbiterSlotIndex: 0, councilSlots: slots }, 2],
  ]) {
    asked.length = 0;
    const question = new AbortController();
    const reply = post('/api/build/chat', { build: savedBuild('Hero'), question: 'What next?', ...settings }, question.signal);
    reply.catch(() => {});
    await until(() => asked.length === models, 'the models to be asked');
    question.abort();
    await assert.rejects(reply);
    await until(() => asked.every(({ signal }) => signal.aborted), 'the models to be stopped');
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    assert.equal(asked.length, models, 'The arbiter is not asked about drafts that nobody waits for');
  }
});

test('RC14 P2 another character ends the running coach question', async (t) => {
  const page = await openHero(t, { subTab: 'coach', settings: WITH_AI, builds: HERO_AND_ALT(), ai: [{ answer: 'Alt needs a new crown.' }] });
  const asking = page.hold('POST /api/build/chat');
  await page.type('build-ask-input', 'Is my crown good?');
  await page.click('build-ask-send-btn');
  await page.app.gameLogs(...AS_ALT);
  await page.idle();

  assert.equal(asking[0].entry.aborted, true, 'The connection is closed, so the hub stops too');
  assert.equal(page.toasts.at(-1)[0], 'Build Coach Answer Not Used');
  assert.equal(page.text('build-coach-live-trace'), '', 'It is no error');
  assert.doesNotMatch(page.text('build-coach-thread'), /Is my crown good/);
  assert.equal(page.el('build-ask-input').value, 'Is my crown good?');

  asking.stop();
  await page.click('build-ask-send-btn');
  assert.match(page.text('build-coach-thread'), /Is my crown good\?.*Alt needs a new crown\./);
  assert.deepEqual(page.app.pobBridge.loadCharacterMemory('Hero').chatMessages, []);
});

test('RC14 a coach question that the build outran comes back complete, not as a message without an answer', async (t) => {
  const page = await openHero(t, { subTab: 'coach', settings: WITH_AI, ai: [{ answer: 'Keep it.' }] });
  page.app.pob.answer = () => ({ ok: true });
  page.app.clipboard.setText('Item Class: Helmets\nRarity: RARE\nSpare Crown\nIron Crown\n--------\n+30 to maximum Life');
  await page.click('build-coach-attach-clip-btn');
  assert.match(page.text('build-coach-chips'), /Spare Crown/);

  const asking = page.hold('POST /api/build/chat');
  await page.type('build-ask-input', 'Is the spare crown better?');
  await page.click('build-ask-send-btn');
  assert.match(page.text('build-coach-thread'), /Is the spare crown better\?/);
  assert.equal(page.text('build-coach-chips'), '');

  await page.click('.build-subtab-btn[data-bsub="shopper"]');
  await page.click('build-quick-slot-toggle-btn');
  await page.choose('build-quick-slot-select', 'Helmet');
  await page.type('build-quick-slot-text', 'Rarity: RARE\nNew Crown\nIron Crown\n--------\n+90 to maximum Life');
  await page.click('build-quick-slot-apply-btn');
  await page.click('.build-subtab-btn[data-bsub="coach"]');
  await asking[0].go();

  assert.equal(page.toasts.at(-1)[0], 'Build Coach Answer Not Used');
  assert.doesNotMatch(page.text('build-coach-thread'), /Is the spare crown better/);
  assert.equal(page.el('build-ask-input').value, 'Is the spare crown better?');
  assert.match(page.text('build-coach-chips'), /Spare Crown/);

  asking.stop();
  await page.click('build-ask-send-btn');
  assert.match(page.text('build-coach-thread'), /Is the spare crown better\?.*Keep it\./);
  assert.match(page.prompts.at(-1), /Spare Crown/);
});

const listing = (name) => ({ id: name, itemName: name, priceText: '5 exalted', isInstantBuyout: true, tradeUrl: 'https://www.pathofexile.com/trade2', explicitMods: [], rawItemText: `Rarity: RARE\n${name}\nIron Crown` });
const planWith = (...names) => ({
  ok: true,
  plan: { summary: 'Crowns', recommendedOption: 'A', shoppingOptions: { A: { title: 'Crowns', items: [{ slot: 'Helmet', title: 'Crown', liveListings: names.map(listing) }] } } },
});

test('RC14 P2 a plan that stays on screen keeps its notices and gets the rest of its listing checks', async (t) => {
  for (const ending of ['stopped', 'failed']) {
    await t.test(`the new plan is ${ending}`, async (t2) => {
      const page = await openHero(t2, { subTab: 'shopper', answers: { 'POST /api/build/advise': planWith('Red Crown', 'Blue Crown') } });
      const tested = page.hold('pob:engine-simulate-item');
      const testing = () => page.text('shopper-sim-progress-bar').match(/\((\d\/\d)\)/)?.[1] || '';
      await page.click('build-generate-btn');
      await tested[0].answer({ ok: true, slot: 'Helmet', dpsDeltaPct: 11, ehpDeltaPct: 1 });
      assert.equal(testing(), '1/2');
      await page.choose('build-trade-mode-select', 'instant');
      assert.match(page.text('build-recs-main'), /Trade Purchase Type filter changed/);

      const asking = page.hold('POST /api/build/advise');
      await page.click('build-generate-btn');
      assert.equal(testing(), '', 'The checks make way for the new plan');
      await tested[1].answer({ ok: true, slot: 'Helmet', dpsDeltaPct: 77, ehpDeltaPct: 7 });
      if (ending === 'stopped') await page.click('build-cancel-plan-btn');
      else await asking[0].answer(httpStatus(500, { ok: false, error: 'The Trade site is down.' }));
      assert.equal(page.text('build-advisor-status'), ending === 'stopped' ? 'Upgrade Shopper cancelled.' : 'Could not generate plan: The Trade site is down.');
      assert.match(page.text('build-recs-main'), /Trade Purchase Type filter changed/);
      assert.equal(testing(), '1/2');

      await tested[2].answer({ ok: true, slot: 'Helmet', dpsDeltaPct: 22, ehpDeltaPct: 2 });
      assert.deepEqual(tested.map(({ body }) => body.itemText.split('\n')[1]), ['Red Crown', 'Blue Crown', 'Blue Crown'], 'A finished check is not repeated');
      assert.equal(testing(), '');
      assert.match(page.text('build-recs-main'), /\+11% .*\+22% /);
      assert.doesNotMatch(page.text('build-recs-main'), /77%|Checking in local PoB2/);

      page.answer('POST /api/build/advise', planWith('Green Crown'));
      await page.click('build-generate-btn');
      assert.doesNotMatch(page.text('build-recs-main'), /Trade Purchase Type filter changed/, 'The new plan was made with that filter');
    });
  }
});

test('RC14 a changed setting ends the listing checks visibly', async (t) => {
  const page = await openHero(t, { subTab: 'shopper', answers: { 'POST /api/build/advise': planWith('Red Crown') } });
  page.hold('pob:engine-simulate-item');
  await page.click('build-generate-btn');
  await page.choose('build-trade-mode-select', 'instant');
  assert.match(page.text('shopper-sim-progress-bar'), /Testing live Trade listings/);
  assert.match(page.text('build-recs-main'), /Checking in local PoB2/);
  page.hold('pob:engine-lab');
  await page.choose('build-waystone-select', 't16+');
  assert.equal(page.text('shopper-sim-progress-bar'), '');
  assert.doesNotMatch(page.text('build-recs-main'), /Checking in local PoB2/);
});

test('RC14 a feedback draft names none of the saved characters, also when the Build tab was never opened', async (t) => {
  const page = await openPage(t, { config: { slimMode: true }, builds: [savedBuild('Zorblax'), savedBuild('Quuxina')] });
  await page.evaluate("POE2_OPEN_FEEDBACK_REVIEW({ kind: 'bug', title: 'Wrong gear for Zorblax', detail: 'It showed the ring of quuxina.' })");
  assert.equal(page.el('feedback-review-title-input').value, '[Bug] (shopper) Wrong gear for [redacted]');
  assert.match(page.el('feedback-review-body-input').value, /It showed the ring of \[redacted\]\./);
});

test('RC14 a picture that arrives late is not attached to the next question', async (t) => {
  const picture = { ok: true, dataUrl: `data:image/png;base64,${Buffer.from('snip').toString('base64')}` };
  const page = await openPage(t);
  await page.receive('overlay:open-drawer', { tab: 'ask' });
  const snipping = page.hold('overlay:capture-screen-snip');
  await page.click('ask-snip-btn');
  await page.receive('overlay:open-ask', { itemText: 'Rarity: RARE\nOther Crown\nIron Crown' });
  await snipping[0].answer(picture);
  assert.equal(page.toasts.at(-1)[0], 'Screenshot Not Attached');
  assert.equal(page.text('ask-attach-summary'), '✅ Attached & ready to send: 1 item');

  await page.click('ask-snip-btn');
  await snipping[1].answer(picture);
  assert.match(page.text('ask-attach-summary'), /1 item.*1 screenshot/);
});

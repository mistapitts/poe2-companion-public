'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const isolated = require('./helpers/isolated-env');
const { WITH_AI, openHero, savedBuild } = require('./helpers/renderer-page');
const { KnowledgeBase } = require('../hub/kb');
const { fitPlanToBudget, parseBudgetToTradeCap } = require('../hub/pob-parser');

const REPO = path.resolve(__dirname, '..');
const openBundledKb = () => new KnowledgeBase(path.join(REPO, 'kb'), path.join(fs.mkdtempSync(path.join(isolated.root, 'kb-')), 'personal_notes.md'));
const instant = (kb, question) => { const hits = kb.selectAutoAnswerHits(question); return hits.length ? kb.formatAutoAnswerResponse(hits, question) : null; };

test('RC16 Knowledge Base: the total is the short answer also when it stands in a later note', () => {
  const kb = openBundledKb();
  for (const question of ['How many weapon set passive skill points do I get in the campaign?', 'how many weapon set passive points in the campaign', 'how much passive skill points do I get from the campaign']) {
    assert.match(instant(kb, question).tldr, /Acts 1\u20136 is 24/, question);
  }
});

test('RC16 Knowledge Base: a question for permanent bonuses is not answered with the endgame alone', () => {
  const kb = openBundledKb();
  const parts = (question) => instant(kb, question).kbCitations.map((heading) => heading.slice(0, 5));
  for (const [question, expected] of [
    ['What permanent maximum life bonuses are there?', ['Act 1', 'Act 5', 'Endga']],
    ['Which permanent bonuses give spirit?', ['Act 1', 'Act 3', 'Act 5', 'Endga']],
    ['which permanent bonuses give maximum mana', ['Act 4', 'Endga']],
    ['permanent elemental resistance', ['Act 1', 'Act 2', 'Act 3', 'Act 4', 'Endga']],
  ]) assert.deepEqual(parts(question), expected, question);
  assert.deepEqual(parts('Which expedition boon gives spirit?'), ['Endga']);
  assert.deepEqual(parts('permanent spirit bonus in the endgame'), ['Endga']);
});

test('RC16 Shopper: a pick that the AI prices above the budget is not said to fit it', () => {
  const planOf = (cost) => {
    const plan = { recommendedOption: 'D', recommendedReason: `Option D at ${cost} is the best.`, shoppingOptions: { D: { title: 'Ring', items: [{ slot: 'Ring 1', title: 'Ring', estimatedCost: cost }] } } };
    fitPlanToBudget(plan, { budgetCap: parseBudgetToTradeCap('50 ex', 200, { exalted: 1, divine: 200 }), divineExaltedRate: 200, currencyRatesMap: { exalted: 1, divine: 200 } });
    return plan;
  };
  assert.equal(planOf('60 ex').recommendedReason, 'The AI expects a higher price for this pick, so its search was limited to your budget (50 ex).');
  assert.equal(planOf('40 ex').recommendedReason, 'Option D at 40 ex is the best.');
});

test('RC16 Build Coach: the first answer survives when the AI only asks for more calculations and then fails', async (t) => {
  const page = await openHero(t, {
    subTab: 'coach',
    settings: WITH_AI,
    ai: [
      { answer: 'Cap your resistances first.', simRequests: [{ kind: 'whatif', label: 'Add Rapid Casting', addSupportName: 'Rapid Casting' }] },
      { answer: '', simRequests: [{ kind: 'query', label: 'Stats', queryType: 'stats' }] },
      '',
    ],
  });
  page.app.pob.answer = async () => ({ ok: true, dpsDeltaPct: 3, ehpDeltaPct: 0, lifeDelta: 0, before: {}, after: {}, stats: { combinedDps: 100, totalEhp: 50 } });
  await page.type('build-ask-input', 'What should I upgrade?');
  await page.click('build-ask-send-btn');
  assert.equal(page.prompts.length, 3);
  assert.match(page.text('build-coach-thread'), /Written before the calculations.*Cap your resistances first\./s);
});

test('RC16 Ask AI: a Build Coach question that ends with a character switch says so', async (t) => {
  const page = await openHero(t, { settings: WITH_AI, builds: [savedBuild('Mage'), savedBuild('Hero')], ai: ['Cap your resistances.'] });
  await page.receive('overlay:open-drawer', { tab: 'ask' });
  page.hold('POST /api/build/chat');
  await page.type('ask-input', 'What should I upgrade next?');
  await page.click('ask-send-btn');
  await page.receive('overlay:character-updated', { name: 'Mage', level: 80, className: 'Sorceress', identityConfirmed: true });
  assert.match(page.text('ask-status'), /character or build changed/);
  assert.equal(page.toasts.at(-1)[0], 'Build Coach Answer Not Used');
  assert.equal(page.document.getElementById('ask-input').value, 'What should I upgrade next?');
});

test('RC16 Shopper: a guide page that cannot be read is named as such, to the player and to the AI', async (t) => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => (new URL(String(url)).hostname === '127.0.0.1' ? realFetch(url, init) : new Response('{}', { status: 503 }));
  t.after(() => { globalThis.fetch = realFetch; });
  const page = await openHero(t, { subTab: 'shopper', settings: WITH_AI, ai: [{ recommendedOption: 'A', summary: 'Plan', shoppingOptions: { A: { title: 'Ring', items: [{ slot: 'Ring 1', title: 'Ring' }] } } }] });
  // The app reads known guide sites only, so this one is never asked.
  await page.type('build-target-input', 'https://guides.example/spark');
  await page.click('build-target-save-btn');
  assert.match(page.text('build-advisor-status'), /Linked Target Build: guides\.example\/spark — the page could not be read/);
  await page.click('build-generate-btn');
  assert.match(page.prompts.at(-1), /TARGET BUILD GUIDE ===[^=]*could not read this page/);
});

test('RC16 Knowledge Base: how to get in does not answer how to get out', () => {
  const kb = openBundledKb();
  kb.publishEntry({ title: 'How do I get into the Zalor vault?', body: '**TL;DR:** Use the east door.\n- Details.' });
  assert.equal(instant(kb, 'How do I get into the Zalor vault')?.tldr, 'Use the east door.');
  assert.equal(instant(kb, 'How do I get out of the Zalor vault?'), null);
});

test('RC16 Ask AI: the chat keeps what was typed next to a recording', async (t) => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (new URL(String(url)).hostname === '127.0.0.1') return realFetch(url, init);
    const reply = String(url).endsWith('/transcriptions') ? { text: 'where does it drop' } : { choices: [{ message: { content: 'In the vault.' }, finish_reason: 'stop' }] };
    return new Response(JSON.stringify(reply));
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const page = await openHero(t, { settings: { aiMode: 'api', aiProvider: 'openai', apiKey: 'test-key-for-a-fake-provider' } });
  await page.receive('overlay:open-drawer', { tab: 'ask' });
  for (const [typed, shown] of [['Zalor ring:', /Zalor ring: where does it drop/], ['', /You\s*where does it drop/]]) {
    page.evaluate("state.askAttachments.audioBase64 = 'AAAA'; state.askAttachments.audioMimeType = 'audio/webm';");
    await page.type('ask-input', typed);
    await page.click('ask-send-btn');
    assert.match(page.text('ask-chat-thread'), shown);
  }
});

test('Campaign reward sources and the spoken Reforging Bench answer match the question', () => {
  const kb = openBundledKb();
  for (const [element, source] of [['Cold', 'Beira'], ['Lightning', 'Sisters of Garukhan'], ['Fire', 'Blackjaw']]) {
    for (const start of ['Which quest gives ', 'Which permanent bonuses give ']) {
      const answer = instant(kb, start + element + ' Resistance?');
      assert.match(answer.answer, new RegExp(source + '.*10% ' + element));
    }
  }
  for (const source of ['campaign quests', 'bosses']) {
    const answer = instant(kb, 'Which ' + source + ' give passive skill points?');
    assert.equal(answer.answer.match(/\+2 Weapon Set Passive Skill Points/g).length, 12);
  }
  for (const start of ['Which quest', 'Who']) {
    assert.match(instant(kb, start + ' unlocks the reforging bench?').tldr, /Varric.*Reforging/);
  }
});

test('Campaign answers respect Atlas, named zones and all requested rewards', () => {
  const kb = openBundledKb();
  assert.equal(instant(kb, 'Which boss gives both cold resistance and maximum Life?'), null);
  assert.equal(instant(kb, 'Which quest gives both cold resistance and the salvage bench?'), null);
  assert.match(instant(kb, 'Which boss gives permanent cold resistance without a charm?').answer, /Beira/);
  const combined = instant(kb, 'Which quest rewards give fire and cold resistance?').answer;
  assert.match(combined, /Blackjaw/);
  assert.match(combined, /Beira/);
  const handIn = instant(kb, 'Which quest gives passive points in Kingsmarch?');
  assert.match(handIn.tldr, /Journey's End|Dark Mists/);
  assert.doesNotMatch(handIn.answer, /Crowbell/);
  assert.equal(instant(kb, 'Which quests give atlas passive points?'), null);
  const answer = instant(kb, 'Which boss gives passive skill points in the Jungle Ruins?').answer;
  assert.match(answer, /Mighty Silverfist/);
  assert.doesNotMatch(answer, /Crowbell/);
  for (const [query, a, b] of [['cold resistance and fire resistance', /Beira/, /Blackjaw/],
    ['passive points and spirit', /Crowbell/, /Gembloom Skull/], ['passive points and maximum life', /Crowbell/, /Candlemass/]]) {
    const result = instant(kb, 'Which quests give ' + query + '?').answer;
    assert.match(result, a);
    assert.match(result, b);
  }
});

test('A singular reward source must cover all rewards, including within an act', () => {
  const kb = openBundledKb();
  assert.equal(instant(kb, 'Which boss gives permanent resistance and Spirit in Act 1?'), null);
  const passives = instant(kb, 'Which quest rewards give passive skill points in Act 2?').answer;
  assert.match(passives, /Kabala/);
  assert.match(passives, /Final Letter/);
  for (const question of ['Which boss rewards both fire and cold resistance?', 'Which boss rewards fire resistance and spirit?',
    'Which boss drops lightning resistance charms?',
    ...['gives', 'drops', 'awards', 'provides', 'grants', 'rewards', 'do you kill for'].map(verb =>
    'Which boss ' + verb + ' both cold resistance and maximum Life in Act 1?'),
    'Which boss or quest grants both fire and cold resistance?', 'Which quest or boss gives passive points and spirit?']) {
    assert.equal(instant(kb, question), null, question);
  }
  for (const question of ['What permanent quest rewards give resistance to cold, fire and lightning?',
    'List every quest reward that gives cold, fire and lightning resistance']) {
    const result = instant(kb, question);
    for (const source of ['Beira', 'Blackjaw', 'Sisters of Garukhan']) assert.ok(result?.answer.includes(source), question);
  }
  assert.match(instant(kb, 'Which boss gives cold resistance in Act 1?').answer, /Beira/);
});

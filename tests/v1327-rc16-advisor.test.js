'use strict';

// The Build tab: what was calculated for one state of the character is marked or left out once that state is gone,
// and what the player picks is passed on exactly as it is shown.

const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/isolated-env');

const { WITH_AI, enter, httpStatus, levelUp, openHero, pobCode, pobXml, savedBuild } = require('./helpers/renderer-page');
const { parsePobXml } = require('../hub/pob-parser');

const OUTDATED = /Outdated/;
const listing = (name, more = {}) => ({ id: name, itemName: name, priceText: '5 exalted', isInstantBuyout: true, tradeUrl: 'https://www.pathofexile.com/trade2', explicitMods: ['+50 to maximum Life'], rawItemText: `Rarity: RARE\n${name}\nIron Crown`, ...more });
const upgrade = (slot, title, names = [], more = {}) => ({ slot, title, liveListings: names.map((name) => listing(name)), ...more });
const planOf = (shoppingOptions, more = {}) => ({ ok: true, plan: { summary: 'A plan', recommendedOption: Object.keys(shoppingOptions)[0], shoppingOptions, ...more } });
const oneCrown = () => planOf({ A: { title: 'Crowns', items: [upgrade('Helmet', 'Crown', ['Red Crown'])] } });
const twoPieces = () => planOf({ B: { title: 'Two pieces', items: [upgrade('Helmet', 'Crown', ['Red Crown']), upgrade('Boots', 'Boots', ['Red Boots'])] } });

const gem = (name, dpsDeltaPct, more = {}) => ({ name, tier: 1, dpsDeltaPct, ...more });
const labFor = (skill = 'Spark', more = {}) => ({
  ok: true,
  socketGroupIndex: 1,
  supportGems: { mainSkill: skill, socketGroupIndex: 1, currentSupports: [], availableNow: [gem('Controlled Destruction', 28)] },
  nextPassives: [], respecWins: [], ascendancyOrder: [], anointments: [], statWeights: [], jewelPriority: [],
  ...more,
});
const statsOf = (more = {}) => ({ combinedDps: 1000, totalEhp: 5000, life: 1000, fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 30, ...more });
const NO_PRICES = { 'GET /api/build/emotion-prices': { ok: true, emotions: {} } };
const withLab = (lab = labFor(), answers = {}) => ({ 'pob:engine-load': { ok: true }, 'pob:engine-lab-report': lab, ...NO_PRICES, ...answers });
const COACH_ANSWERS = { ok: true, edition: 'public', answer: 'Keep it.', simRequests: [] };

const tab = (page, name) => page.click(`.build-subtab-btn[data-bsub="${name}"]`);
const refreshLab = async (page) => { await tab(page, 'lab'); await page.click('build-lab-refresh-btn'); };
const skillBox = (page, group) => page.all('.rotation-skill-chk').find((chk) => chk.dataset.skillGroup === String(group));
const toggleSkill = async (page, group) => {
  const chk = skillBox(page, group);
  chk.checked = !chk.checked;
  chk.dispatch('change');
  await page.idle();
};
const switchToOrb = async (page) => { await toggleSkill(page, 2); await toggleSkill(page, 1); };
const tick = async (page, kind, name) => {
  const chk = page.all('.export-select-chk').find((el) => el.dataset.expKind === kind && el.dataset.expName === name);
  assert.ok(chk, `${kind} ${name} is not offered`);
  chk.checked = !chk.checked;
  chk.dispatch('change');
  await page.idle();
};
const ask = async (page, text) => {
  await tab(page, 'coach');
  await page.type('build-ask-input', text);
  await page.click('build-ask-send-btn');
};
const lastAsked = (page) => page.sent('POST /api/build/chat').at(-1);
const chatOf = (page, name = 'Hero') => page.app.pobBridge.loadCharacterMemory(name);
const chatTexts = (messages) => messages.map((m) => m.text);
const removeSave = async (page, id, value) => { page.el(id).value = value; page.el(id).dispatch('change'); await page.idle(); };

const twoSparks = () => savedBuild('Hero', { build: parsePobXml(pobXml({ name: 'Hero' }).replace('Orb of Storms', 'Spark'), { overrideCharacterName: 'Hero' }) });

// ------------------------------------------------------------------------------------------------------------
// Results that belong to an earlier state
// ------------------------------------------------------------------------------------------------------------
const outdatingChanges = {
  'another main skill': (page) => switchToOrb(page),
  'a new level': (page) => page.app.gameLogs(levelUp('Hero', 81)).then(() => page.idle()),
  'another Waystone tier': (page) => removeSave(page, 'build-waystone-select', 't16+'),
};
for (const [change, apply] of Object.entries(outdatingChanges)) {
  test(`RC16 Shopper calculations made before ${change} are marked and not sent to Build Coach or Quick Goal Help`, async (t) => {
    const page = await openHero(t, {
      subTab: 'shopper',
      answers: {
        'POST /api/build/advise': twoPieces(),
        'POST /api/build/chat': COACH_ANSWERS,
        'POST /api/build/goal-triage': { ok: true, recommendations: [] },
        'pob:engine-simulate-item': { ok: true, dpsDeltaPct: 28, ehpDeltaPct: 15 },
        'pob:engine-simulate-bundle': { ok: true, dpsDeltaPct: 44, ehpDeltaPct: 20, slots: ['Helmet', 'Boots'] },
      },
    });
    await page.click('build-generate-btn');
    assert.match(page.text('build-recs-main'), /\+28% DPS/);
    assert.match(page.text('shopper-bundle-sim-slot'), /\+44% DPS/);
    assert.doesNotMatch(page.text('build-recs-main'), OUTDATED);
    await ask(page, 'Which one first?');
    assert.equal(lastAsked(page).shopperPlan.shoppingOptions.B.items[0].liveListings[0].pobSim.dpsDeltaPct, 28);
    assert.equal(lastAsked(page).bundleSimB.dpsDeltaPct, 44);

    page.hold('pob:engine-simulate-item');
    await apply(page);
    await tab(page, 'shopper');
    if (change !== 'another main skill') {
      assert.match(page.text('build-recs-main'), /Outdated.*\+28% DPS/);
      assert.match(page.text('shopper-bundle-sim-slot'), OUTDATED);
    }
    await ask(page, 'And now?');
    const { shopperPlan, bundleSimB } = lastAsked(page);
    assert.equal(shopperPlan.shoppingOptions.B.items.length, 2, 'The plan itself is still sent');
    assert.doesNotMatch(JSON.stringify(shopperPlan), /"dpsDeltaPct":28/);
    assert.equal(bundleSimB, null);
    await tab(page, 'lab');
    await page.click('.build-goal-quick-btn');
    assert.doesNotMatch(JSON.stringify(page.sent('POST /api/build/goal-triage').at(-1).shopperPlan), /"dpsDeltaPct":28/);
  });
}

test('RC16 a failed listing check of an earlier state is not sent either', async (t) => {
  const page = await openHero(t, {
    subTab: 'shopper',
    answers: { 'POST /api/build/advise': oneCrown(), 'POST /api/build/chat': COACH_ANSWERS, 'pob:engine-simulate-item': { ok: false, error: 'Old problem' } },
  });
  await page.click('build-generate-btn');
  await removeSave(page, 'build-waystone-select', 't16+');
  await ask(page, 'Which one?');
  assert.doesNotMatch(JSON.stringify(lastAsked(page).shopperPlan), /Old problem/);
});

test('RC16 a repeated report of the same level or zone does not outdate new calculations', async (t) => {
  const page = await openHero(t, { subTab: 'shopper', answers: { 'POST /api/build/advise': oneCrown(), 'pob:engine-simulate-item': { ok: true, dpsDeltaPct: 28, ehpDeltaPct: 15 } } });
  await page.app.gameLogs(levelUp('Hero', 81));
  await page.idle();
  await page.click('build-generate-btn');
  await page.app.gameLogs(levelUp('Hero', 81));
  await page.idle();
  assert.match(page.text('build-recs-main'), /\+28% DPS/);
  assert.doesNotMatch(page.text('build-recs-main'), OUTDATED);
});

test('RC16 the answer of Quick Goal Help and the Snapshot are marked after a skill change', async (t) => {
  const page = await openHero(t, {
    answers: withLab(labFor('Spark', { scenarios: { unbuffed: statsOf({ combinedDps: 4321 }), mapping: statsOf(), bossing: statsOf() } }), {
      'POST /api/build/goal-triage': { ok: true, recommendations: [{ title: 'Add Controlled Destruction to Spark', detail: '+28% DPS' }] },
    }),
  });
  await refreshLab(page);
  assert.match(page.text('build-char-summary'), /4,321/);
  assert.doesNotMatch(page.text('build-char-summary'), /Outdated/);
  await page.click('.build-goal-quick-btn');
  assert.match(page.text('build-goal-result'), /Controlled Destruction/);
  assert.doesNotMatch(page.text('build-goal-result'), OUTDATED);

  await switchToOrb(page);
  assert.match(page.text('build-goal-result'), /Outdated.*Controlled Destruction/);
  assert.match(page.text('build-char-summary'), /Orb of Storms.*Outdated numbers.*4,321/);
  assert.match(page.text('build-lab-content'), /Outdated.*Controlled Destruction/);
  await page.click('build-goal-close-btn');
  await toggleSkill(page, 1);
  assert.equal(page.text('build-goal-result'), '', 'A closed answer stays closed');
});

test('RC16 an attached item keeps its text but not its old numbers', async (t) => {
  const page = await openHero(t, { subTab: 'coach', answers: { 'POST /api/build/chat': COACH_ANSWERS, 'pob:engine-simulate-item': { ok: true, dpsDeltaPct: 40, ehpDeltaPct: 0 } } });
  page.app.clipboard.setText('Item Class: Belts\nRarity: RARE\nStorm Belt\nLong Belt\n--------\n+40 to maximum Life');
  await page.click('build-coach-attach-clip-btn');
  await removeSave(page, 'build-waystone-select', 't16+');
  await ask(page, 'Is it good?');
  const [sent] = lastAsked(page).attachments;
  assert.match(sent.itemText, /\+40 to maximum Life/);
  assert.doesNotMatch(sent.detail, /\+40%/);
});

test('RC16 gems picked from an outdated Lab go to Build Coach and the export without the old numbers', async (t) => {
  const page = await openHero(t, { answers: withLab(labFor(), { 'POST /api/build/chat': COACH_ANSWERS, 'pob:export-build-planner': { ok: true, fileName: 'Hero.build', counts: {} } }) });
  await refreshLab(page);
  await tick(page, 'supports', 'Controlled Destruction');
  await removeSave(page, 'build-waystone-select', 't16+');
  await page.click('#build-sub-lab .build-export-open-btn');
  await page.click('build-exp-save-btn');
  const [support] = page.sent('pob:export-build-planner').at(-1).selectedSupports;
  assert.equal(support.name, 'Controlled Destruction');
  assert.doesNotMatch(support.note, /28%/);
  await page.click('#build-sub-lab .build-coach-selected-btn');
  await ask(page, 'Good?');
  assert.doesNotMatch(JSON.stringify(lastAsked(page).attachments), /28%/);
});

// ------------------------------------------------------------------------------------------------------------
// The chat
// ------------------------------------------------------------------------------------------------------------
/** The first answer could not be saved. The next save of the second answer has reached the disk, but its reply has not come back. */
async function openWithUnsavedAnswer(t) {
  let n = 0;
  const page = await openHero(t, { subTab: 'coach', answers: { 'POST /api/build/chat': () => ({ ...COACH_ANSWERS, answer: `Answer ${n += 1}` }) } });
  page.answer('pob:save-memory', () => { throw new Error('disk full'); });
  await ask(page, 'Question 1');
  assert.equal(page.toasts.at(-1)[0], 'Answer Not Saved Yet');
  let release;
  const lateReplyTo = (matches) => page.answer('pob:save-memory', async (body, real) => {
    const saved = await real();
    if (matches(body.patch || body) && !release) await new Promise((resolve) => { release = resolve; });
    return saved;
  });
  return { page, lateReplyTo, release: () => release() };
}
/** Clicks without waiting until the page is quiet, because a save is being held back. */
const clickOnly = async (page, id) => { page.el(id).click(); for (let i = 0; i < 200; i += 1) await new Promise((resolve) => { setImmediate(resolve); }); };

test('RC16 a settings change while an answer is being saved does not erase that answer', async (t) => {
  const { page, lateReplyTo, release } = await openWithUnsavedAnswer(t);
  lateReplyTo((patch) => chatTexts(patch.chatMessages || []).includes('Answer 2'));
  page.el('build-ask-input').value = 'Question 2';
  await clickOnly(page, 'build-ask-send-btn');
  page.el('build-trade-mode-select').value = 'instant';
  page.el('build-trade-mode-select').dispatch('change');
  for (let i = 0; i < 200; i += 1) await new Promise((resolve) => { setImmediate(resolve); });
  release();
  await page.idle();
  const all = ['Question 1', 'Answer 1', 'Question 2', 'Answer 2'];
  assert.deepEqual(chatTexts(chatOf(page).chatMessages), all);
  assert.match(page.text('build-coach-thread'), /Question 1.*Answer 1.*Question 2.*Answer 2/);
});

test('RC16 a settings change while the chat is being cleared does not bring the messages back', async (t) => {
  const { page, lateReplyTo, release } = await openWithUnsavedAnswer(t);
  lateReplyTo((patch) => patch.clearChatExplicit);
  await clickOnly(page, 'build-coach-clear-btn');
  page.el('build-trade-mode-select').value = 'instant';
  page.el('build-trade-mode-select').dispatch('change');
  for (let i = 0; i < 200; i += 1) await new Promise((resolve) => { setImmediate(resolve); });
  release();
  await page.idle();
  assert.deepEqual(chatOf(page).chatMessages, []);
  assert.doesNotMatch(page.text('build-coach-thread'), /Question 1/);
  await removeSave(page, 'build-trade-mode-select', 'both');
  assert.deepEqual(chatOf(page).chatMessages, []);
});

test('RC16 a question whose answer never came is not saved by something else', async (t) => {
  const { page } = await openWithUnsavedAnswer(t);
  page.answer('pob:save-memory', (_body, real) => real());
  const asking = page.hold('POST /api/build/chat');
  page.el('build-ask-input').value = 'Question 2';
  await page.click('build-ask-send-btn');
  await removeSave(page, 'build-trade-mode-select', 'instant');
  await asking[0].fail(new Error('The AI is down'));
  assert.deepEqual(chatTexts(chatOf(page).chatMessages), ['Question 1', 'Answer 1'], 'What is answered is saved as soon as that works again');
});

test('RC16 quick replies and Retry leave the draft and its attachments alone', async (t) => {
  const page = await openHero(t, {
    subTab: 'coach',
    answers: {
      'POST /api/build/chat': { ...COACH_ANSWERS, answerId: 'a1', canRetrySmarter: true, clarifyingQuestions: [{ question: 'Bosses or maps?', quickReplies: ['Bosses'] }] },
      'pob:engine-simulate-item': { ok: true, dpsDeltaPct: 40, ehpDeltaPct: 0 },
    },
  });
  await ask(page, 'What next?');
  page.app.clipboard.setText('Item Class: Belts\nRarity: RARE\nStorm Belt\nLong Belt\n--------\n+40 to maximum Life');
  await page.click('build-coach-attach-clip-btn');
  await page.type('build-ask-input', 'My unfinished question');
  const isDraftKept = () => {
    assert.equal(page.el('build-ask-input').value, 'My unfinished question');
    assert.match(page.text('build-coach-chips'), /Storm Belt/);
  };

  await page.click('.coach-qr-btn');
  assert.equal(lastAsked(page).question, 'Bosses');
  assert.deepEqual(lastAsked(page).attachments, []);
  isDraftKept();
  await page.click('.coach-retry-btn');
  assert.equal(lastAsked(page).question, 'What next?');
  assert.deepEqual(lastAsked(page).attachments, []);
  isDraftKept();

  const asking = page.hold('POST /api/build/chat');
  await page.click('.coach-qr-btn');
  await page.click('.coach-qr-btn');
  assert.equal(asking.length, 1);
  assert.equal(page.toasts.at(-1)[0], 'Build Coach Busy');
  isDraftKept();
  await asking[0].fail(new Error('The AI is down'));
  isDraftKept();
});

test('RC16 checks the AI asked for wrongly keep their name and reason', async (t) => {
  const page = await openHero(t, {
    subTab: 'coach',
    answers: { 'POST /api/build/chat': { ...COACH_ANSWERS, answer: 'Take the shield.', simRequests: [{ kind: 'bundle', label: 'Gear plus shield' }], simulationNotes: ['A ninth gem change was left out.'] } },
  });
  await ask(page, 'Shield?');
  assert.match(page.text('build-coach-thread'), /Not verified in Path of Building 2: Gear plus shield: .*incomplete.*Take the shield\./);
  assert.match(page.text('.coach-sim-receipt summary'), /\(0\/1 calculation\)/);
  assert.match(page.el('.coach-sim-receipt').textContent, /Gear plus shield[\s\S]*A ninth gem change was left out\./);
});

test('RC16 when the second AI call fails the first answer and the calculations are kept', async (t) => {
  let n = 0;
  const page = await openHero(t, {
    subTab: 'coach',
    answers: {
      'POST /api/build/chat': () => { n += 1; return n === 1 ? { ...COACH_ANSWERS, answer: 'Take Arc.', simRequests: [{ kind: 'whatif', addSupportName: 'Arc', label: 'Arc' }] } : httpStatus(500, { error: 'overloaded' }); },
      'pob:engine-simulate-whatif': { ok: true, dpsDeltaPct: 12, ehpDeltaPct: 0 },
    },
  });
  await ask(page, 'Arc?');
  assert.match(page.text('build-coach-thread'), /Written before the calculations.*overloaded.*Take Arc\./);
  assert.match(page.el('.coach-sim-receipt').textContent, /DPS \+12%/);
  assert.deepEqual(chatTexts(chatOf(page).chatMessages).length, 2);
});

test('RC16 a calculation without a percentage and the damage of one hit are named as such under the answer', async (t) => {
  const replies = [{ ...COACH_ANSWERS, simFollowupToken: 'x', simRequests: [{ label: 'New gem', kind: 'whatif', addSupportName: 'Pierce' }] }, COACH_ANSWERS];
  const page = await openHero(t, { answers: { 'POST /api/build/chat': () => replies.shift(), 'pob:engine-simulate-whatif': {
    ok: true, fromZero: true, dpsMetricLabel: 'DPS', ehpDeltaPct: 0,
    perSkill: [{ skillName: 'Spark', fromZero: true, metricLabel: 'DPS', after: 900 }, { skillName: 'Comet', dpsDeltaPct: 12, metricLabel: 'Avg Hit' }],
  } } });
  await ask(page, 'And this gem?');
  assert.match(page.el('.coach-sim-receipt').textContent, /DPS from zero \[Spark: DPS from zero, Comet: Average hit \+12%\]/);
  assert.doesNotMatch(page.el('.coach-sim-receipt').textContent, /undefined|null/);
});

test('RC16 every exported build code of an answer can be copied by its name', async (t) => {
  let n = 0;
  const page = await openHero(t, {
    subTab: 'coach',
    answers: {
      'POST /api/build/chat': () => { n += 1; return n === 1 ? { ...COACH_ANSWERS, simRequests: ['Arc', 'Comet'].map((name) => ({ kind: 'whatif', addSupportName: name, exportCode: true, label: `With ${name}` })) } : COACH_ANSWERS; },
      'pob:engine-simulate-whatif': (body) => ({ ok: true, dpsDeltaPct: 12, ehpDeltaPct: 0, pobShareCode: `code-${(body.req || body).addSupportName}` }),
    },
  });
  await ask(page, 'Arc or Comet?');
  assert.deepEqual(page.all('.coach-copy-pob-btn').map((btn) => [btn.textContent.split(': ')[1], btn.dataset.code]), [['With Arc', 'code-Arc'], ['With Comet', 'code-Comet']]);
});

test('RC16 Build Coach can read the end of its own long answer', async (t) => {
  const long = `${'A detail of the plan. '.repeat(200)}Swap your boots last.`;
  const page = await openHero(t, { subTab: 'coach', answers: { 'POST /api/build/chat': { ...COACH_ANSWERS, answer: long } } });
  await ask(page, 'Give me a full plan');
  await ask(page, 'What was the last step?');
  const history = lastAsked(page).history ?? lastAsked(page).chatHistory;
  assert.ok(history.some(({ text }) => text.endsWith('Swap your boots last.')), 'RC15 cut every message after 1,200 characters');
});

test('RC16 a search in the chat history returns the passage it found', async (t) => {
  let n = 0;
  const page = await openHero(t, {
    subTab: 'coach',
    answers: { 'POST /api/build/chat': () => { n += 1; return n === 1 ? { ...COACH_ANSWERS, simRequests: [{ kind: 'history', query: 'rune sockets', label: 'History' }] } : COACH_ANSWERS; } },
    beforeOpen: (app) => {
      app.pobBridge.saveBuild(savedBuild('Hero'));
      app.pobBridge.saveCharacterMemory('Hero', { playstyle: { primarySkills: ['Spark'] }, chatMessages: [{ role: 'assistant', text: `${'Filler words. '.repeat(52)}Keep two rune sockets for resistance.${' More text.'.repeat(40)}`, at: '2026-12-01T10:00:00.000Z' }] });
    },
  });
  await ask(page, 'What did you say about runes?');
  const [{ text }] = page.sent('POST /api/build/chat')[1].simulationResults[0].matches;
  assert.match(text, /Keep two rune sockets for resistance\./);
  assert.ok(text.length <= 320, 'The hub cuts longer passages');
});

test('RC16 saved memory of a character the player has left still reaches that character', async (t) => {
  const page = await openHero(t, { subTab: 'coach', builds: [savedBuild('Mage'), savedBuild('Hero')], answers: { 'POST /api/build/chat': COACH_ANSWERS } });
  await ask(page, 'I like Spark');
  const saving = page.hold('POST /api/build/dream');
  await page.click('build-coach-dream-btn');
  await page.receive('overlay:character-updated', { name: 'Mage', level: 80, className: 'Sorceress', identityConfirmed: true });
  assert.match(page.text('build-char-summary'), /Mage/);
  await saving[0].answer({ ok: true, dreamNotes: ['Prefers Spark'], decisions: [{ topic: 'general', statement: 'Prefers Spark' }] });
  assert.match(JSON.stringify(chatOf(page).dreamNotes), /Prefers Spark/);
  assert.doesNotMatch(JSON.stringify(chatOf(page, 'Mage')), /Prefers Spark/);
  assert.deepEqual(chatTexts(chatOf(page).chatArchive), ['I like Spark', 'Keep it.']);
  assert.match(page.toasts.at(-1).join(' '), /Memory Saved.*Hero/);
});

test('RC16 a build whose saved goals and chat cannot be read is not opened with default goals', async (t) => {
  const page = await openHero(t, { subTab: 'coach', answers: { 'POST /api/build/chat': COACH_ANSWERS } });
  await ask(page, 'I like Spark');
  const before = chatOf(page);
  page.answer('pob:load-memory', () => { throw new Error('hero.memory.json cannot be read right now.'); });
  await page.receive('overlay:pob-imported', { build: savedBuild('Hero', { level: 81 }) });
  assert.deepEqual(page.toasts.at(-1), ['Could Not Open Saved Build', 'hero.memory.json cannot be read right now.']);
  await page.idle();
  assert.deepEqual(chatOf(page), before);

  page.answer('pob:load-memory', (_body, real) => real());
  await page.receive('overlay:pob-imported', { build: savedBuild('Hero', { level: 81 }) });
  assert.match(page.text('build-coach-thread'), /I like Spark/);
});

// ------------------------------------------------------------------------------------------------------------
// Attachments
// ------------------------------------------------------------------------------------------------------------
test('RC16 an item attached again after crafting is sent with its new stats, and the same gem is attached once', async (t) => {
  const page = await openHero(t, { answers: withLab(labFor(), { 'POST /api/build/chat': COACH_ANSWERS, 'pob:engine-simulate-item': { ok: false } }) });
  await refreshLab(page);
  await tick(page, 'supports', 'Controlled Destruction');
  await page.click('#build-sub-lab .build-coach-selected-btn');
  await tab(page, 'lab');
  await page.click('#build-sub-lab .build-coach-selected-btn');
  assert.equal(page.all('#build-coach-chips .coach-chip').length, 1);
  for (const life of [40, 120, 120]) {
    page.app.clipboard.setText(`Item Class: Belts\nRarity: RARE\nStorm Belt\nLong Belt\n--------\n+${life} to maximum Life`);
    await page.click('build-coach-attach-clip-btn');
  }
  await ask(page, 'Better?');
  const belts = lastAsked(page).attachments.filter((a) => /Storm Belt/.test(a.label));
  assert.deepEqual(belts.map((a) => /\+(\d+) to/.exec(a.itemText)[1]), ['40', '120']);
  assert.notEqual(belts[0].label, belts[1].label);
});

test('RC16 importing another character drops the attachments of the one before', async (t) => {
  const page = await openHero(t, { subTab: 'coach', answers: { 'POST /api/build/chat': COACH_ANSWERS, 'pob:engine-simulate-item': { ok: true, dpsDeltaPct: 40, ehpDeltaPct: 0 } } });
  page.app.clipboard.setText('Item Class: Belts\nRarity: RARE\nHero Belt\nLong Belt\n--------\n+40 to maximum Life');
  await page.click('build-coach-attach-clip-btn');
  await page.evaluate('state.autoCharacterUnverified = true');
  await page.receive('overlay:pob-imported', { build: savedBuild('Mage') });
  assert.match(page.text('build-char-summary'), /Mage/);
  await ask(page, 'What next?');
  assert.deepEqual(lastAsked(page).attachments, []);
});

// ------------------------------------------------------------------------------------------------------------
// Lab rows, groups and the export
// ------------------------------------------------------------------------------------------------------------
test('RC16 two groups of the same skill stay apart in the Lab, the gem card, the question and the export', async (t) => {
  const lab = labFor('Spark', {
    additionalSkillSupports: [{ mainSkill: 'Spark', socketGroupIndex: 2, availableNow: [gem('Controlled Destruction', 40)] }],
    supportGems: { mainSkill: 'Spark', socketGroupIndex: 1, availableNow: [gem('Controlled Destruction', 12)] },
  });
  const page = await openHero(t, { builds: [twoSparks()], answers: withLab(lab, { 'POST /api/build/chat': COACH_ANSWERS }) });
  await toggleSkill(page, 2);
  await refreshLab(page);
  assert.match(page.text('build-lab-content'), /Spark \(group 1\)/);
  const shown = [];
  for (const name of page.all('.gem-name-tip')) {
    name.dispatch('mouseover');
    shown.push(/PoB2 Impact:\s*(\S+)/.exec(page.el('.gem-tooltip-floating').textContent)[1]);
    name.dispatch('mouseout');
  }
  assert.deepEqual(shown, ['+12%', '+40%']);

  for (const chk of page.all('#build-lab-content .export-select-chk')) { chk.checked = true; chk.dispatch('change'); }
  await page.click('#build-sub-lab .build-coach-selected-btn');
  await ask(page, 'Which first?');
  assert.deepEqual(lastAsked(page).attachments.map((a) => [a.label, a.socketGroupIndex]), [['Controlled Destruction (Spark (group 1))', 1], ['Controlled Destruction (Spark (group 2))', 2]]);

  await toggleSkill(page, 2);
  await tab(page, 'lab');
  await page.click('#build-sub-lab .build-export-open-btn');
  assert.match(page.text('build-export-drawer'), /1 Support \(Controlled Destruction → Spark \(group 1\)\)/, 'The gem of the group that is no longer checked is gone');
});

test('RC16 a calculation for a named skill uses the checked group of that name', async (t) => {
  let n = 0;
  const page = await openHero(t, {
    builds: [twoSparks()],
    answers: {
      'POST /api/build/chat': () => { n += 1; return n === 1 ? { ...COACH_ANSWERS, simRequests: [{ kind: 'whatif', addSupportName: 'Arc', skillGroupName: 'Spark', label: 'Arc' }] } : COACH_ANSWERS; },
      'pob:engine-simulate-whatif': { ok: true, dpsDeltaPct: 12, ehpDeltaPct: 0 },
    },
  });
  await switchToOrb(page);
  await ask(page, 'Arc?');
  const [asked] = page.sent('pob:engine-simulate-whatif');
  const request = asked.req || asked;
  assert.deepEqual([request.skillGroupIndex, request.selectedSkillGroups], [2, [2]]);
});

test('RC16 Lab rows say what they replace, need and are for', async (t) => {
  const lab = labFor('Spark', {
    supportGems: { mainSkill: 'Spark', socketGroupIndex: 1, availableNow: [gem('Controlled Destruction', 28, { replaces: 'Arcane Tempo', levelRequirement: 41 }), gem('Pierce', 3, { replaces: '', levelRequirement: 0 })] },
    nextPassives: [{ id: 5, name: 'Heart of Ice', points: 3, dpsDeltaPct: 4, ehpDeltaPct: 0, forSkill: 'Spark' }],
    ascendancyOrder: [{ id: 6, name: 'Storm Crown', ascendancy: 'Stormweaver', dpsDeltaPct: 9, ehpDeltaPct: 0, pointsNeeded: 4, requires: ['Rain Maker'], chooseOne: true }],
    anointments: [{ name: 'Swift Blood', dpsDeltaPct: 6, ehpDeltaPct: 0, emotions: [], replaces: 'Old Notable', forSkill: 'Spark' }],
  });
  const page = await openHero(t, { answers: withLab(lab) });
  await refreshLab(page);
  const text = page.el('build-lab-content').textContent.replace(/\s+/g, ' ');
  assert.match(text, /Best Next Moves.*Controlled Destruction \[T1\] \(\+28% DPS · replace Arcane Tempo with Controlled Destruction\).*Heart of Ice \(3 pts · \+4% DPS · for Spark\).*Swift Blood \(.*for Spark · replace Old Notable with Swift Blood\)/);
  assert.match(text, /Controlled Destruction T1 Level 41 .*Replace Arcane Tempo with Controlled Destruction/);
  assert.match(text, /Storm Crown.*Needs 4 points · take Rain Maker first · choose-one passive/);
  assert.doesNotMatch(text, /Level 0|Replace  with/);
  assert.match(page.all('.export-select-chk').find((chk) => chk.dataset.expName === 'Controlled Destruction').dataset.expNote, /replace Arcane Tempo/);
});

test('RC16 the Lab recommends no swap that loses damage, and shows what a choice costs', async (t) => {
  const lab = labFor('Spark', {
    supportGems: { mainSkill: 'Spark', socketGroupIndex: 1, availableNow: [gem('Ballistics', -2.8, { replaces: 'Pierce' })] },
    nextPassives: [{ id: 5, name: 'Heart of Ice', points: 3, dpsDeltaPct: 4, ehpDeltaPct: -3 }],
    ascendancyOrder: [{ id: 6, name: 'Storm Crown', ascendancy: 'Stormweaver', dpsDeltaPct: 9, ehpDeltaPct: -7 }],
    anointments: [{ name: 'Patient Barrier', dpsDeltaPct: -24.8, ehpDeltaPct: 14.5, emotions: [] }],
  });
  const textOf = async (answer) => {
    const page = await openHero(t, { answers: withLab(answer) });
    await refreshLab(page);
    return page.el('build-lab-content').textContent.replace(/\s+/g, ' ');
  };
  const text = await textOf(lab);
  assert.match(text, /Best Next Moves[^·]*Next Passive: Heart of Ice/, 'With the best supports worn, RC15 recommended the one that loses least');
  assert.match(text, /Heart of Ice[^#]*\+4% DPS[^#]*-3% EHP/);
  assert.match(text, /Storm Crown[^#]*\+9% DPS[^#]*-7% EHP/);
  assert.match(text, /#1 Patient Barrier[^#]*-24\.8% DPS[^#]*\+14\.5% EHP/);
  assert.match(await textOf(labFor()), /No anointment improves this build for your upgrade focus\./);
});

test('RC16 the best next passive says what it gives, also when that is defence', async (t) => {
  const move = async (passive) => {
    const page = await openHero(t, { answers: withLab(labFor('Spark', { nextPassives: [{ id: 5, name: 'Thick Skin', points: 3, ...passive }] })) });
    await refreshLab(page);
    return /Next Passive:\s*Thick Skin \(([^)]*)\)/.exec(page.text('build-lab-content'))[1];
  };
  assert.equal(await move({ dpsDeltaPct: 0, ehpDeltaPct: 9 }), '3 pts · +9% EHP', 'RC15 recommended it for "+0% DPS"');
  assert.equal(await move({ dpsDeltaPct: -3, ehpDeltaPct: 9 }), '3 pts · -3% DPS · +9% EHP');
});

test('RC16 the Lab shows what Path of Building warns about', async (t) => {
  const warnings = ['You do not meet the Intelligence requirement of Spark'];
  const page = await openHero(t, { answers: withLab(labFor('Spark', { warnings, mechanicProfile: { diagnostics: [{ code: 'MANA', severity: 'medium', title: 'Mana Sustain Deficit', detail: 'You will run out of mana.' }] } })) });
  await refreshLab(page);
  assert.match(page.text('build-lab-content'), /Sustain Checks \(2\).*You do not meet the Intelligence requirement of Spark.*Mana Sustain Deficit/s);
});

test('RC16 checked respecs and anoints are counted and exported, and what was left out is listed', async (t) => {
  const lab = labFor('Spark', {
    respecWins: [{ id: '77', name: 'Weak Notable', dpsLossPct: 0.1, ehpLossPct: 0 }],
    anointments: [{ name: 'Swift Blood', dpsDeltaPct: 6, ehpDeltaPct: 0, emotions: [] }],
  });
  const page = await openHero(t, { answers: withLab(lab, { 'pob:export-build-planner': { ok: true, fileName: 'Hero.build', counts: { removedPassives: 1, addedAnoints: 0 }, notAdded: [{ name: 'Swift Blood', reason: 'You wear no amulet.' }] } }) });
  await refreshLab(page);
  await tick(page, 'respecs', 'Weak Notable');
  await tick(page, 'anoints', 'Swift Blood');
  assert.match(page.text('#build-sub-lab .build-export-open-btn'), /\(2\)/);
  await page.click('#build-sub-lab .build-export-open-btn');
  assert.match(page.text('build-export-drawer'), /1 Respec · 1 Anoint/);
  await page.click('build-exp-save-btn');
  const sent = page.sent('pob:export-build-planner').at(-1);
  assert.deepEqual([sent.selectedRespecs, sent.selectedAnoints], [[{ id: 77, name: 'Weak Notable' }], [{ name: 'Swift Blood' }]]);
  assert.match(page.text('build-exp-status'), /-1 passives/);
  assert.match(page.text('build-exp-skipped'), /1 selection not added:.*Swift Blood: You wear no amulet\./);
});

test('RC16 a support that takes the place of another one is exported that way, but only for its own skill', async (t) => {
  const lab = labFor('Spark', { supportGems: { mainSkill: 'Spark', socketGroupIndex: 1, currentSupports: ['Pierce I'], availableNow: [gem('Controlled Destruction', 28, { replaces: 'Pierce I' })] } });
  const page = await openHero(t, { answers: withLab(lab, { 'pob:export-build-planner': { ok: true, fileName: 'Hero.build', counts: {} } }) });
  await refreshLab(page);
  await tick(page, 'supports', 'Controlled Destruction');
  await page.click('#build-sub-lab .build-export-open-btn');
  const exportFor = async (skill) => {
    const select = page.all('.build-exp-sup-target-select')[0];
    await page.choose(select, select.options.find((option) => option.textContent.startsWith(skill)).value);
    await page.click('build-exp-save-btn');
    const { targetSkill, targetSkillGroupIndex, replaces, note } = page.sent('pob:export-build-planner').at(-1).selectedSupports[0];
    assert.equal(/^Not calculated for Orb of Storms\./.test(note), skill !== 'Spark', note);
    return [targetSkill, targetSkillGroupIndex, replaces];
  };
  assert.deepEqual(await exportFor('Spark'), ['Spark', 1, 'Pierce I'], 'without it a skill with five supports takes no other one');
  assert.deepEqual(await exportFor('Orb of Storms'), ['Orb of Storms', 2, '']);
  assert.deepEqual(await exportFor('Spark'), ['Spark', 1, 'Pierce I']);
});

test('RC16 a Build Coach lookup is about the main skill the player chose', async (t) => {
  let n = 0;
  const simRequests = [{ kind: 'query', queryType: 'stats', label: 'Stats' }, { kind: 'query', queryType: 'stats', skillGroupName: 'Spark', label: 'Spark' }];
  const page = await openHero(t, { answers: {
    'POST /api/build/chat': () => { n += 1; return n === 1 ? { ...COACH_ANSWERS, simRequests } : COACH_ANSWERS; },
    'pob:engine-query': { ok: true, queryType: 'stats', stats: statsOf() },
  } });
  await switchToOrb(page);
  await ask(page, 'How much damage do I deal?');
  assert.deepEqual(page.sent('pob:engine-query').map(({ selectedSkillGroups }) => selectedSkillGroups), [[2], [1]], 'RC15 used the skill of the import');
});

test('RC16 a respec candidate says how many points it frees', async (t) => {
  const page = await openHero(t, { answers: withLab(labFor('Spark', { respecWins: [{ id: '77', name: 'Far Branch', points: 3, dpsLossPct: 0.4, ehpLossPct: 0 }, { id: '78', name: 'Bad Choice', points: 1, dpsLossPct: -1.2, ehpLossPct: 0 }] })) });
  await refreshLab(page);
  const text = page.text('build-lab-content');
  assert.match(text, /Far Branch\s*-0\.4% DPS \/ \+0% EHP · frees 3 points with the passives behind it/);
  assert.match(text, /Bad Choice\s*\+1\.2% DPS \/ \+0% EHP · frees 1 point(?! with)/, 'a passive that costs damage is no loss');
});

test('RC16 a new Shopper plan replaces the checked items of the old one', async (t) => {
  const crown = (life, cost) => planOf({ A: { title: 'Crown', items: [upgrade('Helmet', 'Life Crown', [], { targetStats: [`+${life} to maximum Life`], estimatedCost: cost })] } });
  const page = await openHero(t, { subTab: 'shopper', answers: { 'POST /api/build/advise': crown(50, '5 ex'), 'pob:export-build-planner': { ok: true, fileName: 'Hero.build', counts: {} } } });
  await page.click('build-generate-btn');
  await tick(page, 'items', 'Life Crown');
  page.answer('POST /api/build/advise', crown(90, '10 ex'));
  await page.click('build-generate-btn');
  assert.equal(page.all('.export-select-chk').find((chk) => chk.dataset.expKind === 'items').checked, false);
  await tick(page, 'items', 'Life Crown');
  await page.click('#build-recs-main .build-export-open-btn');
  await page.click('build-exp-save-btn');
  const { selectedItems } = page.sent('pob:export-build-planner').at(-1);
  assert.equal(selectedItems.length, 1);
  assert.match(selectedItems[0].note, /\+90 to maximum Life[\s\S]*10 ex/);
});

// ------------------------------------------------------------------------------------------------------------
// The Shopper
// ------------------------------------------------------------------------------------------------------------
test('RC16 a listing with warnings or unread modifiers is never called OK, and every warning is shown', async (t) => {
  const page = await openHero(t, { subTab: 'shopper', answers: { 'POST /api/build/advise': oneCrown(), 'pob:engine-simulate-item': { ok: true, dpsDeltaPct: 5, ehpDeltaPct: 5, warnings: ['Not enough Spirit: 30 missing.', 'Fire Resistance falls to 60%.'], unrecognizedMods: [] } } });
  await page.click('build-generate-btn');
  assert.match(page.text('build-recs-main'), /Not enough Spirit: 30 missing\..*Fire Resistance falls to 60%\./);
  page.answer('pob:engine-simulate-item', { ok: true, dpsDeltaPct: 5, ehpDeltaPct: 5, warnings: [], unrecognizedMods: ['Odd modifier'] });
  await page.click('build-generate-btn');
  assert.match(page.text('build-recs-main'), /1 Unparsed Mod/);
  assert.doesNotMatch(page.text('build-recs-main'), /Reqs OK/);
});

test('RC16 the Shopper request carries the goals of the player', async (t) => {
  const page = await openHero(t, {
    subTab: 'shopper',
    answers: { 'POST /api/build/advise': oneCrown() },
    beforeOpen: (app) => {
      app.pobBridge.saveBuild(savedBuild('Hero'));
      app.pobBridge.saveCharacterMemory('Hero', { playstyle: { primarySkills: ['Spark'] }, coreProfile: { economyMode: 'ssf', mustKeep: 'My amulet' } });
    },
  });
  await page.click('build-generate-btn');
  const { playstyle } = page.sent('POST /api/build/advise')[0];
  assert.deepEqual([playstyle.economyMode, playstyle.mustKeep, playstyle.primarySkills], ['ssf', 'My amulet', ['Spark']]);
});

test('RC16 Auto Focus is balanced again after the slider was used, and changes nothing when it already was', async (t) => {
  const page = await openHero(t, { subTab: 'shopper', answers: withLab(labFor(), { 'POST /api/build/advise': oneCrown() }) });
  await refreshLab(page);
  await tab(page, 'shopper');
  await page.click('build-slider-auto-chk');
  await page.click('build-generate-btn');
  assert.ok(page.sent('POST /api/build/advise').at(-1).pobLab, 'Balanced by hand is what Auto was');
  page.el('build-focus-slider').value = '7';
  page.el('build-focus-slider').dispatch('input');
  page.el('build-focus-slider').dispatch('change');
  await page.idle();
  await page.click('build-generate-btn');
  assert.equal(page.sent('POST /api/build/advise').at(-1).focusTick, 7);
  await page.click('build-slider-auto-chk');
  await page.click('build-generate-btn');
  const { focusTick, playstyle } = page.sent('POST /api/build/advise').at(-1);
  assert.deepEqual([focusTick, playstyle.focusTick], [4, 4]);
});

test('RC16 a budget without a usable amount is refused instead of replaced', async (t) => {
  const page = await openHero(t, { subTab: 'shopper', answers: { 'POST /api/build/advise': oneCrown(), 'POST /api/build/goal-triage': { ok: true, recommendations: [] } } });
  await page.choose('build-budget-select', 'custom');
  for (const amount of ['', '0', '-5']) {
    await page.type('build-custom-budget-amount', amount);
    await page.click('build-generate-btn');
    assert.deepEqual(page.sent('POST /api/build/advise'), [], `"${amount}"`);
    assert.equal(page.toasts.at(-1)[0], 'Enter a Budget');
  }
  await page.type('build-custom-budget-amount', '40');
  await page.click('build-generate-btn');
  assert.equal(page.sent('POST /api/build/advise')[0].budget, '40 ex');

  await tab(page, 'lab');
  await page.type('build-goal-budget-input', '0');
  await page.click('.build-goal-quick-btn[data-goal="budget"]');
  assert.deepEqual(page.sent('POST /api/build/goal-triage'), []);
  await page.type('build-goal-budget-input', '');
  await page.click('.build-goal-quick-btn[data-goal="budget"]');
  assert.equal(page.sent('POST /api/build/goal-triage')[0].budgetText, '40 ex');
});

test('RC16 a wanted modifier that the AI wrote with its number beside it is readable', async (t) => {
  const targetStats = ['+80 to maximum Life', { template: '+#% to Fire Resistance', min: 40 }, { template: 'Adds # to # Cold Damage', min: 20 }, { template: 'Spirit', min: 30 }, { template: 'Movement Speed' }, { id: 'explicit.stat_1' }];
  const page = await openHero(t, { subTab: 'shopper', answers: { 'POST /api/build/advise': planOf({ A: { title: 'One', items: [{ slot: 'Boots', title: 'Boots', targetStats }] } }) } });
  await page.click('build-generate-btn');
  assert.match(page.text('build-recs-main'), /Target Mods: \+80 to maximum Life · \+40% to Fire Resistance · Adds # to # Cold Damage \(at least 20\) · Spirit \(at least 30\) · Movement Speed(?! ·)/);
});

test('RC16 the plan shows its passives, its anoint and what was left out', async (t) => {
  const page = await openHero(t, { subTab: 'shopper', answers: { 'POST /api/build/advise': planOf({ A: { title: 'One', items: [], removedItems: ['Gold Ring'] } }, { passiveAndAnoint: { nextNodes: ['Heart of Ice', 'Lightning Rod'], bestAnoint: 'Swift Blood', why: 'More Spark damage.' } }) } });
  await page.click('build-generate-btn');
  assert.match(page.text('build-recs-main'), /Left out of this option because of your budget or the item limit: Gold Ring.*Next passives: Heart of Ice, Lightning Rod.*Best anoint: Swift Blood.*More Spark damage\./);
});

test('RC16 what Trade could not filter by is also shown next to the listings it found', async (t) => {
  const note = 'Some requested mod(s) could not be auto-filtered (+3 to Level of all Spell Skills) — verify those rolls on Trade.';
  const page = await openHero(t, { subTab: 'shopper', answers: { 'POST /api/build/advise': planOf({ A: { title: 'Crowns', items: [upgrade('Helmet', 'Crown', ['Red Crown'], { tradeSearchNote: note })] } }), 'pob:engine-simulate-item': { ok: true, dpsDeltaPct: 5, ehpDeltaPct: 5 } } });
  await page.click('build-generate-btn');
  assert.match(page.text('build-recs-main'), /could not be auto-filtered \(\+3 to Level of all Spell Skills\).*Live For Sale Right Now.*Red Crown/);
  assert.doesNotMatch(page.text('build-recs-main'), /No listings matched/);
  await removeSave(page, 'build-trade-mode-select', 'whisper');
  assert.match(page.text('build-recs-main'), /could not be auto-filtered.*No listings matched the selected Trade Purchase Type filter/);
});

test('RC16 opening the next listings tests them', async (t) => {
  const names = ['One', 'Two', 'Three', 'Four', 'Five'];
  const page = await openHero(t, { subTab: 'shopper', answers: { 'POST /api/build/advise': planOf({ A: { title: 'Crowns', items: [upgrade('Helmet', 'Crown', names)] } }), 'pob:engine-simulate-item': { ok: true, dpsDeltaPct: 5, ehpDeltaPct: 5 } } });
  await page.click('build-generate-btn');
  assert.equal(page.sent('pob:engine-simulate-item').length, 3);
  const more = page.el('.more-listings-details');
  for (let i = 0; i < 2; i += 1) {
    more.open = true;
    more.dispatch('toggle');
    await page.idle();
  }
  assert.deepEqual(page.sent('pob:engine-simulate-item').map((body) => body.itemText.split('\n')[1]), names);
  assert.equal(page.el('build-recs-main').textContent.match(/\+5% DPS/g).length, 5);
});

test('RC16 a target guide that cannot be read is not linked and the old one stays', async (t) => {
  const page = await openHero(t, { subTab: 'shopper', answers: { 'POST /api/build/target': { ok: true, target: { kind: 'note', label: 'My guide' } } } });
  await page.type('build-target-input', 'my guide');
  await page.click('build-target-save-btn');
  assert.match(page.text('build-target-linked-pill'), /My guide/);
  for (const answer of [httpStatus(400, { error: 'This is a Path of Exile 1 build.' }), { ok: true, target: { kind: 'invalid', error: 'This is a Path of Exile 1 build.' } }]) {
    page.answer('POST /api/build/target', answer);
    await page.type('build-target-input', pobCode({ name: 'Hero' }).slice(0, 80));
    await page.click('build-target-save-btn');
    assert.match(page.text('build-advisor-status'), /This is a Path of Exile 1 build\./);
    assert.match(page.text('build-target-linked-pill'), /My guide/);
  }
});

// ------------------------------------------------------------------------------------------------------------
// When the Lab runs, and with what
// ------------------------------------------------------------------------------------------------------------
const labRuns = (page) => page.sent('pob:engine-lab-report').length;

test('RC16 a level counts when PoB2 meets other enemies or resistances with it', async (t) => {
  for (const [tier, from, to, matters] of [['auto', 79, 82, true], ['auto', 82, 84, true], ['auto', 85, 90, false], ['t16+', 79, 90, false], ['t1-5', 60, 66, false], ['t1-5', 70, 71, false], ['t11-15', 70, 77, false]]) {
    await t.test(`${tier}: ${from} to ${to}`, async (t2) => {
      const page = await openHero(t2, { builds: [savedBuild('Hero', { level: from })], answers: withLab(), clientLog: '' });
      await page.receive('overlay:character-updated', { name: 'Hero', level: from, className: 'Sorceress', identityConfirmed: true });
      await page.choose('build-waystone-select', tier === 'auto' ? 't1-5' : 'auto');
      await page.choose('build-waystone-select', tier);
      await refreshLab(page);
      assert.doesNotMatch(page.text('build-lab-content'), OUTDATED);
      await page.receive('overlay:character-updated', { name: 'Hero', level: to, className: 'Sorceress', identityConfirmed: true });
      assert.equal(OUTDATED.test(page.text('build-lab-content')), matters);
    });
  }
});

test('RC16 "Manual only" calculates on Refresh alone, "Periodically" also outside of town', async (t) => {
  await t.test('manual', async (t2) => {
    const page = await openHero(t2, { answers: withLab() });
    await refreshLab(page);
    await page.choose('build-waystone-select', 't16+');
    await switchToOrb(page);
    assert.equal(labRuns(page), 1);
    assert.match(page.text('build-lab-content'), OUTDATED);
    await refreshLab(page);
    assert.equal(labRuns(page), 2);
  });
  await t.test('periodic', async (t2) => {
    const page = await openHero(t2, { answers: withLab(), config: { pobLabAutoMode: 'periodic' } });
    await page.app.gameLogs(enter('The Grelwood'));
    await page.idle();
    const before = labRuns(page);
    await page.app.gameLogs(levelUp('Hero', 81));
    await page.idle();
    assert.equal(labRuns(page), before + 1);
  });
});

test('RC16 the automatic Lab trusts the main process about which zones are safe', async (t) => {
  for (const [zone, inSafeZone] of [['The Hideaway', true], ['All That Remains', true], ['Oriath Harbour', false]]) {
    await t.test(zone, async (t2) => {
      const page = await openHero(t2, { answers: withLab(), config: { pobLabAutoMode: 'town' } });
      await page.receive('overlay:zone-changed', { zone, initial: false, inSafeZone });
      const before = labRuns(page);
      await page.app.gameLogs(levelUp('Hero', 81));
      await page.idle();
      assert.equal(labRuns(page) > before, inSafeZone);
    });
  }
});

test('RC16 going back to the town of an earlier act does not change the act PoB2 calculates for', async (t) => {
  const page = await openHero(t, { builds: [savedBuild('Hero', { level: 40 })], answers: withLab(), clientLog: '' });
  await page.receive('overlay:character-updated', { name: 'Hero', level: 40, className: 'Sorceress', identityConfirmed: true });
  await page.receive('overlay:zone-changed', { zone: 'Ziggurat Encampment', initial: false, inSafeZone: true });
  await refreshLab(page);
  await page.receive('overlay:zone-changed', { zone: 'Clearfell Encampment', initial: false, inSafeZone: true });
  assert.doesNotMatch(page.text('build-lab-content'), OUTDATED);
  await refreshLab(page);
  assert.deepEqual(page.sent('pob:engine-lab-report').map((body) => body.campaignAct), [3, 3]);
});

test('RC16 a Lab that waits for a safe zone runs on arrival there', async (t) => {
  const page = await openHero(t, { answers: withLab(), config: { pobLabAutoMode: 'town' } });
  await page.receive('overlay:zone-changed', { zone: 'The Grelwood', initial: false, inSafeZone: false });
  await page.app.gameLogs(levelUp('Hero', 81));
  await page.idle();
  const before = labRuns(page);
  assert.match(page.text('build-lab-content'), OUTDATED);
  await page.receive('overlay:zone-changed', { zone: 'The Hideaway', initial: false, inSafeZone: true });
  assert.equal(labRuns(page), before + 1);
  assert.doesNotMatch(page.text('build-lab-content'), OUTDATED);
});

test('RC16 the Lab shows its numbers without waiting for prices', async (t) => {
  const lab = labFor('Spark', { anointments: [{ name: 'Swift Blood', dpsDeltaPct: 6, ehpDeltaPct: 0, emotions: ['Ire'] }] });
  const page = await openHero(t, { answers: withLab(lab) });
  const pricing = page.hold('GET /api/build/emotion-prices');
  await refreshLab(page);
  assert.match(page.text('build-lab-content'), /Controlled Destruction/);
  assert.equal(page.el('build-lab-refresh-btn').disabled, false);
  await pricing[0].answer({ ok: true, exaltedConversionVerified: true, emotions: { ire: { exaltedValue: 7, fullName: 'Liquid Ire' } } });
  assert.match(page.el('build-lab-content').textContent, /Swift Blood[\s\S]*7 ex/);
});

test('RC16 anoints are calculated again for another skill and when Refresh Anoints comes during a run', async (t) => {
  const lab = (body) => labFor('Spark', { anointments: body.includeAnoints === false ? [] : [{ name: `Best for ${body.selectedSkillGroups.join()}`, dpsDeltaPct: 50, ehpDeltaPct: 0, emotions: [] }] });
  const page = await openHero(t, { answers: withLab(lab) });
  await refreshLab(page);
  await refreshLab(page);
  assert.deepEqual(page.sent('pob:engine-lab-report').map((body) => body.includeAnoints), [true, false], 'Nothing changed, so the saved ones are used');
  await switchToOrb(page);
  await refreshLab(page);
  assert.match(page.el('build-lab-content').textContent, /Best for 2/);
  assert.doesNotMatch(page.el('build-lab-content').textContent, /Best for 1/);

  const running = page.hold('pob:engine-lab-report');
  await refreshLab(page);
  page.el('build-lab-anoint-refresh-btn').click();
  await page.idle();
  await running[0].go();
  assert.equal(running[1].body.includeAnoints, true);
  await running[1].go();
});

// ------------------------------------------------------------------------------------------------------------
// The Snapshot and Quick Gear
// ------------------------------------------------------------------------------------------------------------
test('RC16 the Snapshot names the act and measures resistances against what that act needs', async (t) => {
  for (const [level, res, label, cls] of [[10, 30, 'Act 1 (0%)', 'ok'], [32, 45, 'Act 3 (-20%)', 'warn'], [45, 60, 'Act 4 (-30%)', 'warn'], [70, 75, 'Endgame (-60%)', 'warn']]) {
    await t.test(`level ${level}`, async (t2) => {
      const page = await openHero(t2, { builds: [savedBuild('Hero', { level, build: { stats: statsOf({ fireRes: res, coldRes: res, lightningRes: res }), configResistancePenalty: 0 } })], clientLog: '' });
      assert.ok(page.text('build-char-summary').includes(label), page.text('build-char-summary'));
      assert.deepEqual(page.all('#build-char-summary .build-res-cell').slice(0, 3).map((cell) => cell.classList.contains(cls)), [true, true, true]);
    });
  }
});

test('RC16 in the endgame the Snapshot measures a resistance against its own cap', async (t) => {
  const page = await openHero(t, { builds: [savedBuild('Hero', { build: { stats: statsOf({ fireResMax: 80, coldRes: 78, coldResMax: 78 }) } })] });
  assert.deepEqual(page.all('#build-char-summary .build-res-cell').slice(0, 3).map((cell) => cell.classList.contains('warn')), [true, false, false]);
});

test('RC16 the Snapshot of a character immune to Chaos damage does not show a Chaos hit of 0', async (t) => {
  const page = await openHero(t, { builds: [savedBuild('Hero', { build: { stats: statsOf({ physMaxHit: 2783, chaosMaxHit: 0, chaosImmune: true }) } })] });
  assert.match(page.text('build-char-summary'), /Max Hit P\/F\/C\/L\/Ch: 2,783\/0\/0\/0\/Immune/);
});

test('RC16 a tested item says in which slot it was better, and says nothing twice', async (t) => {
  const warnings = ['Old Shield is taken off: it cannot be worn together with Red Crown', 'Not in these numbers, because Path of Building 2 cannot calculate it: Odd modifier'];
  const sim = { ok: true, dpsDeltaPct: 5, ehpDeltaPct: 5, slot: 'Weapon 2', testedSlots: ['Weapon 1', 'Weapon 2'], offhandCleared: true, warnings, unrecognizedMods: ['Odd modifier'] };
  let n = 0;
  const page = await openHero(t, {
    subTab: 'shopper',
    answers: {
      'POST /api/build/advise': oneCrown(),
      'POST /api/build/chat': () => { n += 1; return n === 1 ? { ...COACH_ANSWERS, simRequests: [{ kind: 'item', slot: 'Weapon', itemText: 'Rarity: RARE\nStorm Song\nAttuned Wand', label: 'Wand' }] } : COACH_ANSWERS; },
      'pob:engine-simulate-item': sim,
    },
  });
  await page.click('build-generate-btn');
  const card = page.text('build-recs-main');
  assert.match(card, /→ Weapon 2/);
  assert.match(card, /Old Shield is taken off.*Odd modifier/);
  assert.doesNotMatch(card, /Unparsed|no offhand/);
  await ask(page, 'Is this wand better?');
  assert.equal(page.text('build-coach-thread').match(/Odd modifier/g).length, 1);
  page.app.clipboard.setText('Item Class: Wands\nRarity: RARE\nStorm Song\nAttuned Wand\n--------\n+40 to maximum Life');
  await page.click('build-coach-attach-clip-btn');
  await ask(page, 'And this one?');
  assert.equal(lastAsked(page).attachments.at(-1).detail.match(/Odd modifier/g).length, 1);
});

test('RC16 tests of items know whether the player wants damage or defence', async (t) => {
  const itemText = 'Item Class: Rings\nRarity: RARE\nStorm Loop\nGold Ring\n--------\n+40 to maximum Life';
  const simRequests = [{ kind: 'item', slot: 'Ring', itemText, label: 'Ring' }, { kind: 'bundle', items: [{ slot: 'Ring', itemText }, { slot: 'Ring', itemText }], label: 'Two rings' }, { kind: 'whatif', slot: 'Ring', itemText, addNodeNames: ['Heart of Ice'], label: 'Ring and passive' }];
  let n = 0;
  const page = await openHero(t, {
    subTab: 'shopper',
    answers: {
      'POST /api/build/advise': twoPieces(),
      'POST /api/build/chat': () => { n += 1; return n === 1 ? { ...COACH_ANSWERS, simRequests } : COACH_ANSWERS; },
      'pob:engine-simulate-item': { ok: true, dpsDeltaPct: 5, ehpDeltaPct: 5 },
      'pob:engine-simulate-bundle': { ok: true, dpsDeltaPct: 5, ehpDeltaPct: 5, slots: ['Ring 1', 'Ring 2'] },
      'pob:engine-simulate-whatif': { ok: true, dpsDeltaPct: 5, ehpDeltaPct: 5 },
    },
  });
  await page.click('build-slider-auto-chk');
  page.el('build-focus-slider').value = '7';
  page.el('build-focus-slider').dispatch('input');
  page.el('build-focus-slider').dispatch('change');
  await page.idle();
  await page.click('build-generate-btn');
  await ask(page, 'Which ring?');
  page.app.clipboard.setText(itemText);
  await page.click('build-coach-attach-clip-btn');
  const ticks = (channel) => page.sent(channel).map(({ focusTick }) => focusTick);
  assert.deepEqual([ticks('pob:engine-simulate-item'), ticks('pob:engine-simulate-bundle'), ticks('pob:engine-simulate-whatif')], [[7, 7, 7, 7], [7, 7], [7]], 'RC15 picked the ring slot as if damage and defence counted the same');
});

test('RC16 an imported average hit is not called DPS', async (t) => {
  const page = await openHero(t, { builds: [savedBuild('Hero', { build: { stats: statsOf({ combinedDps: 0, averageHit: 7654 }) } })] });
  assert.match(page.text('build-char-summary'), /Avg Hit\s*7,654/);
  assert.doesNotMatch(page.text('build-char-summary'), /DPS/);
});

test('RC16 Quick Gear changes nothing when the item does not go in the chosen slot, and names the slot it used', async (t) => {
  const page = await openHero(t, { subTab: 'shopper' });
  await page.click('build-quick-slot-toggle-btn');
  const update = async (chosen, used) => {
    const rawXml = page.app.pobBridge.loadSavedBuild('Hero').rawXml;
    page.answer('pob:engine-simulate-whatif', { ok: true, appliedItemCount: 1, exportedXml: rawXml, slots: [used] });
    const saves = page.sent('pob:save-build').length;
    if (!page.visible('build-quick-slot-text')) await page.click('build-quick-slot-toggle-btn');
    await page.choose('build-quick-slot-select', chosen);
    await page.type('build-quick-slot-text', 'Rarity: RARE\nStorm Song\nAttuned Wand\n--------\n+40 to maximum Mana');
    await page.click('build-quick-slot-apply-btn');
    return [page.sent('pob:save-build').length - saves, ...page.toasts.at(-1).slice(0, 2)];
  };
  assert.deepEqual(await update('Weapon 2', 'Weapon 1'), [0, 'Wrong Slot — Gear Not Changed', 'This item goes in Weapon 1, not in Weapon 2. Choose Weapon 1 and click Update Slot again.']);
  assert.deepEqual(await update('Helmet', 'Charm 1'), [0, 'Wrong Slot — Gear Not Changed', 'This item goes in Charm 1, not in Helmet. Import your character again to add it.']);
  assert.equal(page.el('build-quick-slot-text').value.includes('Storm Song'), true, 'The text stays for the next try');
  assert.deepEqual(await update('Weapon 1', 'Weapon 1 Swap'), [1, 'Gear Slot Updated', 'Weapon 1 Swap → Storm Song']);
});

test('RC16 Quick Gear without PoB2 keeps the rarity, the base type and the free modifier slots of the item', async (t) => {
  const item = (rarity, names, mods, end = []) => [`Item Class: Boots`, `Rarity: ${rarity}`, ...names, '--------', 'Quality: +10% (augmented)', 'Evasion Rating: 40', '--------', 'Requires: Level 20', '--------', 'Item Level: 30', '--------', ...mods, ...end].join('\n');
  const expected = [
    [item('Normal', ['Rawhide Boots'], []), ['Normal', 'Rawhide Boots', 'Rawhide Boots', 0]],
    [item('Magic', ['Quick Rawhide Boots'], ['+10% increased Movement Speed']), ['Magic', 'Quick Rawhide Boots', 'Quick Rawhide Boots', 0]],
    [item('Rare', ['Storm Pace', 'Rawhide Boots'], ['+5 to Dexterity (implicit)', '+20 to maximum Life', '+10% to Fire Resistance']), ['Rare', 'Storm Pace', 'Rawhide Boots', 4]],
    [item('Rare', ['Storm Pace', 'Rawhide Boots'], ['+20 to maximum Life'], ['--------', 'Corrupted']), ['Rare', 'Storm Pace', 'Rawhide Boots', 0]],
  ];
  for (const [text, fields] of expected) {
    const page = await openHero(t, { subTab: 'shopper', answers: { 'pob:engine-simulate-whatif': { ok: false, error: 'PoB2 is not available' } } });
    await page.click('build-quick-slot-toggle-btn');
    await page.choose('build-quick-slot-select', 'Boots');
    await page.type('build-quick-slot-text', text);
    await page.click('build-quick-slot-apply-btn');
    const { rarity, name, baseType, openSlots } = page.sent('pob:save-build').at(-1).equipped.Boots;
    assert.deepEqual([rarity, name, baseType, openSlots], fields);
    page.close();
  }
});

test('RC17 an open export follows new supports, preserves the filename and the tier filter retains unranked gems', async (t) => {
  const lab = labFor('Spark', { supportGems: { mainSkill: 'Spark', socketGroupIndex: 1,
    availableNow: [gem('Bleed II', 18, { tier: 0, metricLabel: 'Avg Hit' }), gem('Poison I', 15, { tier: 0 })] } });
  const page = await openHero(t, { answers: withLab(lab) });
  await refreshLab(page);
  await page.click('#build-sub-lab .build-export-open-btn');
  await page.type('build-exp-new-name', 'My route');
  await tick(page, 'supports', 'Bleed II');
  await tick(page, 'supports', 'Poison I');
  await removeSave(page, 'build-lab-tier-filter', '2');
  assert.match(page.text('build-export-drawer'), /2 Supports/);
  assert.equal(page.el('build-exp-new-name').value, 'My route');
  assert.equal(page.all('.build-exp-sup-target-select').length, 2);
  const gemTip = page.all('.gem-name-tip').find((node) => node.textContent.includes('Bleed II'));
  gemTip.dispatch('mouseover');
  assert.match(page.el('.gem-tooltip-floating').textContent, /Impact:\s*\+18% Avg Hit/);
});

test('RC17 newer league prices win, then expiry requests fresh prices without another Lab run', async (t) => {
  const lab = labFor('Spark', { anointments: [{ name: 'Swift Blood', dpsDeltaPct: 6, ehpDeltaPct: 0, emotions: ['Ire'] }] });
  const page = await openHero(t, { answers: withLab(lab) });
  const pricing = page.hold('GET /api/build/emotion-prices');
  const quote = (value) => ({ ok: true, exaltedConversionVerified: true, emotions: { ire: { exaltedValue: value, fullName: 'Liquid Ire' } } });
  await refreshLab(page);
  await page.evaluate("saveHubSettings({poe2League: 'Standard'})");
  await page.idle();
  await pricing[1].answer(quote(7));
  await pricing[0].answer(quote(99));
  const text = () => page.el('build-lab-content').textContent;
  assert.match(text(), /Swift Blood[\s\S]*7 ex/);
  assert.doesNotMatch(text(), /99 ex/);
  page.evaluate('const realNow = Date.now; Date.now = () => realNow() + 16 * 60_000');
  await removeSave(page, 'build-lab-tier-filter', '2');
  assert.equal(pricing.length, 3);
  await pricing[2].answer(quote(9));
  assert.match(text(), /Swift Blood[\s\S]*9 ex/);
  assert.equal(labRuns(page), 1);
});

test('RC17 cancel also cancels the deferred anointment rescan', async (t) => {
  const page = await openHero(t, { answers: withLab() });
  await refreshLab(page);
  const scans = page.hold('pob:engine-lab-report');
  await refreshLab(page);
  page.el('build-lab-anoint-refresh-btn').click();
  await page.idle();
  await page.click('build-lab-cancel-btn');
  await scans[0].answer({ ok: false, error: 'Cancelled' });
  assert.equal(scans.length, 1);
});

test('RC17 no gear offers no purchase and an unlinked target leaves no old linked label', async (t) => {
  const page = await openHero(t, { subTab: 'shopper', answers: {
    'POST /api/build/advise': { ok: true, importIncomplete: true, plan: { summary: 'Import equipped gear first.', shoppingOptions: {} } },
    'POST /api/build/target': { ok: true, target: { kind: 'note', label: 'My guide' } },
  } });
  await page.type('build-target-input', 'my guide');
  await page.click('build-target-save-btn');
  await page.click('build-target-clear-btn');
  assert.doesNotMatch(page.text('build-advisor-status') + page.text('build-target-linked-pill'), /My guide/);
  await page.click('build-generate-btn');
  assert.match(page.text('build-advisor-status'), /equipped gear/);
  assert.doesNotMatch(page.text('build-recs-main'), /Recommended Pick/);
});

test('RC17 history searches cannot match the new question or claim a PoB2 calculation', async (t) => {
  let first = true;
  const page = await openHero(t, { subTab: 'coach', answers: { 'POST /api/build/chat': () => {
    const simRequests = first ? [{ kind: 'history', query: 'amulet sale', label: 'Earlier messages' }] : [];
    first = false;
    return { ...COACH_ANSWERS, simRequests };
  } } });
  await ask(page, 'Did I mention an amulet sale?');
  assert.equal(lastAsked(page).simulationResults[0].matches?.length || 0, 0);
  assert.doesNotMatch(page.el('build-coach-thread').textContent, /Verified in local PoB2/);
});

test('RC17 the next page of listings is tested even when another page is still running', async (t) => {
  const item = upgrade('Helmet', 'Crown', ['One', 'Two', 'Three', 'Four'], { extraListingIds: ['Five'], liveQueryId: 'query' });
  const page = await openHero(t, { subTab: 'shopper', answers: {
    'POST /api/build/advise': planOf({ A: { title: 'Crowns', items: [item] } }),
    'pob:engine-simulate-item': { ok: true, dpsDeltaPct: 5, ehpDeltaPct: 5 },
    'POST /api/trade/fetch-more': { listings: [listing('Five')] },
  } });
  await page.click('build-generate-btn');
  const pending = page.hold('pob:engine-simulate-item');
  const more = page.el('.more-listings-details');
  more.open = true;
  more.dispatch('toggle');
  await page.idle();
  page.el('.build-load-more-listings-btn').click();
  await page.idle();
  pending.stop();
  await pending[0].go();
  assert.deepEqual(page.sent('pob:engine-simulate-item').map((entry) => entry.itemText.split('\n')[1]), ['One', 'Two', 'Three', 'Four', 'Five']);
});

test('RC17 reimport preserves the unfinished goals of this character and clears its success line', async (t) => {
  const page = await openHero(t, { subTab: 'coach', answers: withLab() });
  await page.click('build-coach-goals-btn');
  await page.type('build-intake-planned', 'Finish the campaign');
  await page.click('build-paste-toggle-btn');
  await page.type('build-paste-input', pobCode({ name: 'Hero' }));
  await page.click('build-paste-import-btn');
  assert.match(page.text('build-pob-progress'), /Loaded Hero/);
  assert.equal(page.el('build-intake-planned').value, 'Finish the campaign');
  await page.advance(6100);
  assert.doesNotMatch(page.text('build-pob-progress'), /Loaded Hero/);
});

test('RC17 league and purchase type notices clear when the original choices return', async (t) => {
  const page = await openHero(t, { subTab: 'shopper', answers: { 'POST /api/build/advise': oneCrown() } });
  await page.click('build-generate-btn');
  const text = () => page.text('build-recs-main');
  const league = async (name) => {
    await page.evaluate(`saveHubSettings({poe2League: ${JSON.stringify(name)}})`);
    await page.idle();
  };
  const old = page.evaluate('state.hubSettings.poe2League');
  await removeSave(page, 'build-trade-mode-select', 'instant');
  await league('Standard');
  assert.match(text(), /Purchase Type filter changed/);
  assert.match(text(), /Active league changed/);
  await removeSave(page, 'build-trade-mode-select', 'both');
  await league(old);
  assert.doesNotMatch(text(), /Purchase Type filter changed|Active league changed/);
});

test('RC17 Slim Mode describes manual refresh and older imports show the date', async (t) => {
  const hero = savedBuild('Hero', { build: { importedAt: '2022-05-01T15:00:00Z' } });
  const page = await openHero(t, { builds: [hero], subTab: 'lab', config: { slimMode: true } });
  assert.match(page.text('build-lab-content'), /Slim Mode pauses automatic Lab runs/);
  assert.match(page.el('.build-char-title-row').textContent, /2022/);
});

test('Copy takes just the question or answer in both chats, including selected text', async t => {
  const page = await openHero(t, { subTab: 'coach', answers: { 'POST /api/build/chat': () => ({ ...COACH_ANSWERS, answer: 'Answer **one**' }) } });
  await ask(page, 'Question <one>');
  for (const thread of ['build-coach-thread', 'ask-chat-thread']) {
    if (thread === 'ask-chat-thread') {
      await page.receive('overlay:open-drawer', { tab: 'ask' });
      page.evaluate("saveAskChatStore({ active: [{ role: 'user', text: 'Question <one>' }, { role: 'assistant', text: 'Answer **one**' }], archived: [] }); renderAskChatThread()");
    }
    for (const [role, text] of [['user', 'Question <one>'], ['assistant', 'Answer **one**']]) {
      await page.click('#' + thread + ' .coach-msg.' + role + ' .chat-copy');
      assert.equal(await page.app.clipboard.api.readText(), text);
    }
  }
  page.evaluate("window.getSelection = () => ({ anchorNode: { parentElement: document.querySelector('#ask-chat-thread .coach-msg') }, toString: () => 'selected words' })");
  await page.press('ask-chat-thread', 'c', { ctrlKey: true });
  assert.equal(await page.app.clipboard.api.readText(), 'selected words');
  assert.equal(page.evaluate('state.modalOpen'), true);
  for (const isEditable of [false, true]) {
    page.app.windows[0].webContents.emit('context-menu', {}, { isEditable, selectionText: 'words' });
    assert.ok(page.app.contextMenu.some(entry => entry.role === 'copy'));
  }
});

test('Coach shows a single average hit gained from zero even with an older DPS headline', async (t) => {
  const replies = [{ ...COACH_ANSWERS, simFollowupToken: 'x', simRequests: [{ label: 'Enable trigger', kind: 'whatif', addSupportName: 'Pierce' }] }, COACH_ANSWERS];
  const page = await openHero(t, { answers: { 'POST /api/build/chat': () => replies.shift(), 'pob:engine-simulate-whatif': {
    ok: true, dpsDeltaPct: 0, dpsMetricLabel: 'DPS', ehpDeltaPct: 0,
    perSkill: [{ skillName: 'Spark', fromZero: true, metricLabel: 'Avg Hit', before: 0, after: 55.3 }],
  } } });
  await ask(page, 'Enable the trigger?');
  assert.match(page.el('.coach-sim-receipt').textContent, /Average hit from zero/);
});

test('Lab and HUD agree near the final act and after returning to town', async t => {
  for (const [level, zones, act] of [[66, ["Asala's Dream"], 6], [65, ['The Ziggurat Refuge', 'Clearfell'], 7], [92, ['Kingsmarch', 'Clearfell'], 7]]) {
    const page = await openHero(t, { builds: [savedBuild('Hero', { level })], answers: withLab(), clientLog: '' });
    await page.receive('overlay:character-updated', { name: 'Hero', level, className: 'Sorceress', identityConfirmed: true });
    for (const zone of zones) await page.receive('overlay:zone-changed', { zone, initial: false, inSafeZone: true });
    await refreshLab(page);
    assert.equal(page.sent('pob:engine-lab-report').at(-1).campaignAct, act);
    assert.match(page.text('zone-widget-act'), new RegExp('−' + (act - 1) * 10 + '% res'));
  }
});

test('Coach uses only the saved local catalog for choices and requests', async t => {
  const seat = { provider: 'ollama', model: 'qwen3' };
  const page = await openHero(t, { subTab: 'coach', settings: { aiMode: 'api', aiProvider: 'ollama', aiModel: 'qwen3',
    modelCouncil: { enabled: true, slotCount: 2, slots: [seat, seat] } },
    answers: { 'POST /api/providers/models': { models: [{ id: 'qwen3' }] }, 'POST /api/build/chat': COACH_ANSWERS } });
  await page.receive('overlay:open-drawer', { tab: 'aiSetup' });
  await page.click('ai-fetch-models-btn');
  const models = () => page.evaluate("getInlineAvailableCouncilOptions().filter(c => c.provider === 'ollama').map(c => c.model).join()");
  assert.equal(models(), 'qwen3');
  await page.type('ai-ollama-url', 'localhost:3333');
  page.answer('POST /api/providers/models', { models: [] });
  await page.click('ai-fetch-models-btn');
  assert.equal(models(), 'qwen3');
  await page.receive('overlay:open-drawer', { tab: 'build' });
  await tab(page, 'coach');
  page.el('build-council-enabled-chk').checked = true;
  await ask(page, 'Keep Spark?');
  assert.equal(lastAsked(page)?.useCouncil, true);
  assert.equal(lastAsked(page).councilSlots[0].model, 'qwen3');
  await page.evaluate("state._inlineCouncilSlots[0].model = 'missing'; syncInlineBuildCouncilControls()");
  await ask(page, 'Try a missing model?');
  assert.equal(page.sent('POST /api/build/chat').length, 1);
});

test('Superseded Shopper launches restore the listing button', async t => {
  const page = await openHero(t, { subTab: 'shopper', answers: { 'POST /api/build/advise': oneCrown(),
    'overlay:open-trade-url': { superseded: true } } });
  await page.click('build-generate-btn');
  const button = page.all('.build-trade-btn')[0];
  const label = button.textContent;
  await page.click(button);
  assert.equal(button.textContent, label);
  assert.equal(button.disabled, false);
});

test('Campaign Lab refreshes on first Refuge entry and retains endgame in a hideout', async t => {
  const page = await openHero(t, { config: { pobLabAutoMode: 'town' }, builds: [savedBuild('Hero', { level: 65 })], answers: withLab(), clientLog: '' });
  await page.receive('overlay:character-updated', { name: 'Hero', level: 65, className: 'Sorceress', identityConfirmed: true });
  const enterZone = zone => page.receive('overlay:zone-changed', { zone, initial: false, inSafeZone: true });
  await enterZone('Felled Hideout');
  await page.choose('build-waystone-select', 'auto');
  await refreshLab(page);
  assert.equal(page.sent('pob:engine-lab-report').at(-1).campaignAct, 7, 'Auto uses the level-65 hideout hint');
  await page.choose('build-waystone-select', 'campaign');
  await refreshLab(page);
  const reports = () => page.sent('pob:engine-lab-report');
  const count = reports().length;
  assert.notEqual(reports().at(-1).campaignAct, 7);
  await enterZone('The Ziggurat Refuge');
  assert.ok(reports().length > count);
  assert.equal(reports().at(-1).campaignAct, 7);
  await enterZone('Felled Hideout');
  await refreshLab(page);
  assert.equal(reports().at(-1).campaignAct, 7);
  await page.choose('build-waystone-select', 'auto');
  await refreshLab(page);
  assert.equal(reports().at(-1).campaignAct, 7, 'Auto passes the endgame penalty marker after Refuge');
});

test('A partial local refresh still lets the saved Council send a Coach turn', async t => {
  const slots = ['llama3.2', 'qwen3'].map(model => ({ provider: 'ollama', model }));
  const page = await openHero(t, { subTab: 'coach', settings: { aiMode: 'api', aiProvider: 'ollama', aiModel: 'llama3.2',
    modelCouncil: { enabled: true, slotCount: 2, slots } },
    answers: { 'POST /api/providers/models': { models: [{ id: 'llama3.2' }] }, 'POST /api/build/chat': COACH_ANSWERS } });
  await page.receive('overlay:open-drawer', { tab: 'aiSetup' });
  await page.click('ai-fetch-models-btn');
  await page.click('ai-save-btn');
  await page.receive('overlay:open-drawer', { tab: 'build' });
  await tab(page, 'coach');
  page.el('build-council-enabled-chk').checked = true;
  await ask(page, 'Keep Spark?');
  assert.equal(page.sent('POST /api/build/chat').length, 1);
  assert.equal(page.evaluate('state.hubSettings.modelCouncil.slots[1].model'), 'qwen3');
});

test('Local Agent Inbox ignores unavailable API Council seats', async t => {
  const seat = { provider: 'ollama', model: 'qwen3' };
  const page = await openHero(t, { subTab: 'coach', settings: { aiMode: 'api', aiProvider: 'ollama', aiModel: 'qwen3',
    modelCouncil: { enabled: true, slotCount: 2, slots: [seat, seat] } },
    answers: { 'POST /api/providers/models': { models: [{ id: 'llama3.2' }] }, 'POST /api/build/chat': COACH_ANSWERS } });
  await page.receive('overlay:open-drawer', { tab: 'aiSetup' });
  await page.click('ai-fetch-models-btn');
  await page.click('ai-mode-agent');
  assert.equal(page.evaluate('state.hubSettings.aiMode'), 'agent-inbox');
  await page.receive('overlay:open-drawer', { tab: 'build' });
  await tab(page, 'coach');
  page.el('build-council-enabled-chk').checked = true;
  await ask(page, 'Keep Spark?');
  assert.equal(page.sent('POST /api/build/chat').length, 1);
});

test('An empty Trade retry explains the missing exact match and follows a relaxed continuation', async t => {
  const item = upgrade('Amulet', 'Astramentis', [], { extraListingIds: Array.from({ length: 11 }, (_, i) => String(i)),
    liveQueryId: 'exact', tradeSearchStatus: 'partial', tradeSearchNote: 'Retry from Next Listings' });
  const page = await openHero(t, { subTab: 'shopper', answers: {
    'POST /api/build/advise': planOf({ A: { title: 'Amulets', items: [item] } }),
    'POST /api/trade/fetch-more': { listings: [] },
  } });
  await page.click('build-generate-btn');
  const more = () => {
    page.el('.more-listings-details').open = true;
    return page.click('.build-load-more-listings-btn');
  };
  await more();
  assert.match(page.el('.build-trade-note-row').textContent, /No exact listings.*Next Listings/);
  page.answer('POST /api/trade/fetch-more', { listings: [listing('Amulet')], queryId: 'relaxed', continuationToken: 'new',
    omittedAnointments: ['Echoing Thunder'], extraListingIds: ['last'], total: 2 });
  await more();
  assert.match(page.el('.build-trade-note-row').textContent, /without requiring.*Echoing Thunder/);
  await more();
  assert.equal(page.sent('POST /api/trade/fetch-more').at(-1).queryId, 'relaxed');
});

for (const preset of ['auto', 'campaign']) test(preset + ' keeps Act 4 resistance progress in a hideout at level 40', async t => {
  const page = await openHero(t, { builds: [savedBuild('Hero', { level: 40 })], answers: withLab(), clientLog: '' });
  await page.receive('overlay:character-updated', { name: 'Hero', level: 40, className: 'Sorceress', identityConfirmed: true });
  await page.choose('build-waystone-select', preset);
  for (const zone of ['Kingsmarch', 'Felled Hideout']) {
    await page.receive('overlay:zone-changed', { zone, initial: false, inSafeZone: true });
    await refreshLab(page);
    const lab = page.sent('pob:engine-lab-report').at(-1);
    assert.deepEqual([lab.waystoneTier, lab.campaignAct], ['campaign', 4]);
  }
  await tab(page, 'shopper');
  await page.click('build-generate-btn');
  assert.equal(page.sent('POST /api/build/advise').at(-1).build.campaignAct, 4);
});

test('Next Listings keeps base warnings and retires an empty anointment status', async t => {
  for (const relaxedSearch of [true, false]) {
    const tradeSearchNote = relaxedSearch ? 'No listings found even without requiring the requested anointment (Echoing Thunder).'
      : 'No exact live listings matched. The search does not ask for the base type "Moonglow Band".';
    const item = upgrade('Amulet', 'Astramentis', [], { extraListingIds: ['next'], liveQueryId: 'query',
      tradeSearchStatus: 'zero_matches', tradeSearchNote, relaxedSearch });
    const page = await openHero(t, { subTab: 'shopper', answers: {
      'POST /api/build/advise': planOf({ A: { title: 'Amulets', items: [item] } }),
      'POST /api/trade/fetch-more': { listings: [listing('Amulet')] },
    } });
    await page.click('build-generate-btn');
    page.el('.more-listings-details').open = true;
    await page.click('.build-load-more-listings-btn');
    const note = page.el('.build-trade-note-row').textContent;
    assert.match(note, relaxedSearch ? /Showing listings without requiring.*Echoing Thunder/ : /base type.*Moonglow Band/);
    assert.doesNotMatch(note, /No listings found|No exact live/);
  }
});

test('A malformed swap explains the missing gem in both the answer and receipt', async t => {
  const simRequests = [{ kind: 'whatif', label: 'Swap to Arc', gemChanges: [{ action: 'swap', gemName: 'Arc' }] }];
  const page = await openHero(t, { subTab: 'coach', answers: { 'POST /api/build/chat': { ...COACH_ANSWERS, simRequests } } });
  await ask(page, 'Swap to Arc?');
  for (const text of [page.text('build-coach-thread'), page.el('.coach-sim-receipt').textContent]) {
    assert.match(text, /gem to remove/);
    assert.doesNotMatch(text, /gemName|replaceGemName|skillGroupIndex/);
  }
});

test('A bare amulet retry retains its anointment warning and remaining pages', async t => {
  const item = upgrade('Amulet', 'Astramentis', [], { extraListingIds: Array.from({ length: 11 }, (_, i) => String(i)),
    liveQueryId: 'bare', continuationToken: 'retry', tradeSearchStatus: 'partial', relaxedSearch: true, tradeSearchNote: 'Retry from Next Listings' });
  const page = await openHero(t, { subTab: 'shopper', answers: {
    'POST /api/build/advise': planOf({ A: { title: 'Amulets', items: [item] } }),
    'POST /api/trade/fetch-more': { listings: [listing('Amulet')], omittedAnointments: ['Shattering Daze'] },
  } });
  await page.click('build-generate-btn');
  for (let i = 0; i < 2; i++) {
    page.el('.more-listings-details').open = true;
    await page.click('.build-load-more-listings-btn');
    assert.match(page.el('.build-trade-note-row').textContent, /Showing listings without requiring.*Shattering Daze/);
    assert.equal(page.sent('POST /api/trade/fetch-more').at(-1).continuationToken, 'retry');
  }
});

test('Coach validates dynamic combat settings and translates an unsupported worker setting without leaking its key', async t => {
  const { planSimPass } = require('../hub/coach-sim-schema');
  const curse = { label: 'Cursed enemy', kind: 'whatif', configOverrides: { conditionEnemyCursed: true } };
  assert.equal(planSimPass([curse]).run.length, 1);
  const unsupported = { ...curse, configOverrides: { conditionFixtureUnknown: true } };
  assert.equal(planSimPass([unsupported]).run.length, 0);
  assert.match(planSimPass([unsupported]).dropped[0].reason, /combat setting.*not supported/i);

  for (const ok of [true, false]) {
    // A worker can still reject a setting at runtime (for example, an older
    // local data pack). The unknown key is in the worker reply, not the request.
    const error = 'Ignored unsupported PoB2 config key: conditionFixtureUnknown';
    const replies = [{ ...COACH_ANSWERS, simFollowupToken: 'x', simRequests: [curse] }, COACH_ANSWERS];
    const page = await openHero(t, { answers: { 'POST /api/build/chat': () => replies.shift(),
      'pob:engine-simulate-whatif': ok ? { ok, warnings: [error], dpsDeltaPct: 0, ehpDeltaPct: 0 } : { ok, error } } });
    await ask(page, 'What if the enemy is cursed?');
    const text = page.el('.coach-sim-receipt').textContent;
    assert.match(text, /PoB2 cannot apply one of the requested settings here/i);
    assert.doesNotMatch(text, /config key|conditionFixtureUnknown/);
  }
});

'use strict';

// Ask AI and the Knowledge Base in the real page, with the real main process and hub behind it. The rest of the page is
// tested in v1327-rc16-window.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const isolated = require('./helpers/isolated-env');

const { WITH_AI, enter, httpStatus, levelUp, login, openHero, openPage, savedBuild, pobXml } = require('./helpers/renderer-page');

const RING = 'Item Class: Rings\nRarity: Rare\nDoom Loop\nGold Ring\n--------\nItem Level: 80\n--------\n+80 to maximum Life';
const tab = (page, name) => page.click(`.tab-btn[data-tab="${name}"]`);
/** Questions go to a folder of the player's own agent, a new one for each test. */
const withAgent = () => ({ aiMode: 'agent-inbox', agentInboxDir: fs.mkdtempSync(path.join(isolated.root, 'agent-')) });
const logs = (page, ...lines) => page.app.gameLogs(...lines).then(() => page.idle());

// ------------------------------------------------------------------------------------------------------------
// Ask AI
// ------------------------------------------------------------------------------------------------------------
const CHAT_KEY = 'poe2_public_ask_chat_v1';
const asked = (page) => page.sent('POST /api/ask').map(({ question }) => question);
const thread = (page) => page.text('ask-chat-thread');
const savedChat = (page) => JSON.parse(page.storage.get(CHAT_KEY) || '{}');
const isCoachMode = (page) => page.visible('ask-coach-mode-bar');
async function ask(page, text) {
  await page.type('ask-input', text);
  await page.click('ask-send-btn');
}
async function openAsk(t, options = {}) {
  const page = await openPage(t, { settings: { ...withAgent(), ...WITH_AI }, ai: ['Use fire resistance.'], ...options });
  await page.receive('overlay:open-drawer', { tab: 'ask' });
  return page;
}
/** Hero is playing and has a build, and Ask AI is open. */
async function openAskAsHero(t, options = {}) {
  const page = await openHero(t, options);
  await page.receive('overlay:open-drawer', { tab: 'ask' });
  return page;
}
/** A request that reaches the hub without the page waiting for it. */
async function post(page, route, body) {
  const token = await page.app.invoke('overlay:get-local-api-token');
  const res = await fetch(`http://127.0.0.1:${page.app.hubServer.address().port}${route}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-poe2-local-token': token }, body: JSON.stringify(body) });
  return res.json();
}
const COACH_SAYS = (answer, more = {}) => ({ 'POST /api/build/chat': { ok: true, edition: 'public', answer, simRequests: [], ...more } });
const openQuestions = (page) => page.app.agentInbox.listQuestions({ status: 'open' });
const agentAnswers = async (page, id, answer, more = {}) => { page.app.agentInbox.recordAnswer(id, { answer, agentName: 'Codex', ...more }); await page.app.sleep(20); await page.idle(); };

test('RC16 a player without an imported character gets an answer to every question', async (t) => {
  const page = await openAsk(t);
  const questions = ['Should I keep this ring?', 'What is the best support for Spark?', 'How do I respec passive points?', 'Where is the Grelwood?'];
  for (const question of questions) await ask(page, question);
  assert.deepEqual(asked(page), questions, 'RC15 answered "No character sheet is imported yet!"');
  assert.equal(page.prompts.length, 4);
  assert.equal(isCoachMode(page), false);
  assert.equal(thread(page).split('Use fire resistance.').length, 5);
});

test('RC16 Ask AI leaves Build Coach again once no character sheet is open', async (t) => {
  const page = await openAskAsHero(t, { settings: WITH_AI, ai: ['It is in Act 1.'], answers: COACH_SAYS('Keep it.', { clarifyingQuestions: [{ question: 'Which act?', quickReplies: ['Act 1'] }] }) });
  await ask(page, 'Should I keep this ring?');
  assert.deepEqual([asked(page), isCoachMode(page)], [[], true], 'With a character Build Coach answers, as before');
  assert.match(thread(page), /Keep it\./);

  await logs(page, login(), enter('Clearfell Encampment'), levelUp('Mage', 3));
  await ask(page, 'Should I keep this ring?');
  assert.deepEqual([asked(page), isCoachMode(page)], [['Should I keep this ring?'], false]);
  // A quick reply under an old coach message has nobody to go to.
  await page.click(page.all('.ask-coach-qr-btn')[0]);
  assert.match(page.text('ask-status'), /Not sent, because no character is open/);
  assert.equal(page.sent('POST /api/build/chat').length, 1);
});

test('RC16 a question stays with the character it was asked for', async (t) => {
  const page = await openAskAsHero(t, { settings: withAgent(), builds: [savedBuild('Hero'), savedBuild('Mage')] });
  await ask(page, 'Where is the Grelwood?');
  await logs(page, login(), enter('Clearfell Encampment'), levelUp('Mage', 80));
  await ask(page, 'Where is the Red Vale?');
  const byQuestion = Object.fromEntries(openQuestions(page).map((q) => [q.question, q]));
  assert.equal(byQuestion['Where is the Grelwood?'].characterName, 'Hero', 'RC15 filed it without a name, so the agent calculated with Mage');
  assert.equal(byQuestion['Where is the Red Vale?'].characterName, 'Mage');

  // Hero's answer comes while Mage is on screen. By hand it is still saved as a note about Hero.
  await agentAnswers(page, byQuestion['Where is the Grelwood?'].id, 'East of the camp.', { saveToKb: false });
  await page.click('ask-save-kb-btn');
  assert.equal(page.sent('POST /api/kb/publish')[0].characterName, 'Hero');
});

test('RC16 without a game log a question names the build that is open, and nobody if there is none', async (t) => {
  for (const [builds, name] of [[[savedBuild('Hero')], 'Hero'], [[], '']]) {
    const page = await openPage(t, { settings: withAgent(), builds });
    await page.receive('overlay:open-drawer', { tab: 'build' });
    await page.receive('overlay:open-drawer', { tab: 'ask' });
    await ask(page, 'Where is the Grelwood?');
    assert.equal(page.sent('POST /api/ask')[0].characterName, name);
    assert.equal(openQuestions(page)[0].characterName || '', name);
  }
});

test('RC16 an answer that cannot be saved stays on screen with a warning, and is saved as soon as there is room', async (t) => {
  const page = await openAsk(t, { ai: ['First answer.', 'Second answer.', 'Third answer.'] });
  await ask(page, 'One?');
  page.storageFull = true;
  await ask(page, 'Two?');
  assert.match(thread(page), /Second answer\..*could not save this chat/, 'RC15 lost the answer without a word');
  await tab(page, 'kb');
  await tab(page, 'ask');
  assert.match(thread(page), /First answer\..*Two\?.*Second answer\./);
  page.storageFull = false;
  await ask(page, 'Three?');
  assert.doesNotMatch(thread(page), /could not save/);
  assert.deepEqual(savedChat(page).active.map((m) => m.text), ['One?', 'First answer.', 'Two?', 'Second answer.', 'Three?', 'Third answer.']);
});

test('RC16 old archived messages make room for a new answer', async (t) => {
  class SmallStorage extends Map {
    set(key, value) {
      if (key === CHAT_KEY && value.length > 9000) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      return super.set(key, value);
    }
  }
  const old = (i) => ({ role: i % 2 ? 'user' : 'assistant', text: `Old message ${i} ${'x'.repeat(60)}`, ts: new Date(Date.now() - (i + 100) * 60_000).toISOString() });
  const storage = new SmallStorage();
  storage.set(CHAT_KEY, JSON.stringify({ active: [], archived: Array.from({ length: 60 }, (_, i) => old(i)) }));
  const page = await openAsk(t, { storage, ai: [`New answer. ${'y'.repeat(1500)}`] });
  await ask(page, 'One?');
  assert.doesNotMatch(thread(page), /could not save/);
  const { active, archived } = savedChat(page);
  assert.deepEqual(active.map((m) => m.text.slice(0, 11)), ['One?', 'New answer.']);
  assert.ok(archived.length < 60 && archived.length > 20, `${archived.length} are kept`);
  assert.match(archived[0].text, /^Old message 0 /, 'The newest ones are kept');
});

/** Hero attaches the copied item to the next Build Coach question. */
async function attachRing(page) {
  if (!isCoachMode(page)) await ask(page, 'Should I keep this ring?');
  page.app.clipboard.setText(RING);
  await page.click('ask-coach-attach-clip-btn');
  assert.match(page.text('ask-coach-chips'), /Doom Loop/);
}

test('RC16 an attached item goes out with the next question, whoever answers it, and only once', async (t) => {
  const page = await openAskAsHero(t, {
    config: { jitSeen: { screenCapture: true, voiceDictation: true } }, settings: WITH_AI, ai: ['Nice ring.'], answers: COACH_SAYS('Keep it.'),
  });
  await attachRing(page);
  await page.click('ask-exit-coach-btn');
  assert.match(page.text('ask-coach-chips'), /Doom Loop/, 'RC15 hid it and sent it later with another question');
  await ask(page, 'Where is the Grelwood?');
  assert.match(page.sent('POST /api/ask')[0].itemText, /Doom Loop/);
  assert.equal(page.visible('ask-coach-chips'), false);
  await ask(page, 'And the Red Vale?');
  assert.equal(page.sent('POST /api/ask')[1].itemText, '');

  // A voice clip that could not be turned into text goes to the normal AI, with the item that is on screen.
  await attachRing(page);
  page.answer('POST /api/transcribe', httpStatus(500, { error: 'busy' }));
  await page.click('mic-btn');
  await page.advance(3000);
  page.recorders.at(-1).words = 'should I keep it?';
  await page.click('ask-send-btn');
  await page.idle();
  if (asked(page).length === 2) await page.click('ask-send-btn');
  const spoken = page.sent('POST /api/ask')[2];
  assert.ok(spoken.audioBase64);
  assert.match(spoken.itemText, /Doom Loop/, 'RC15 left it out');
});

test('RC16 an unanswered question gets its attached item back', async (t) => {
  const page = await openAskAsHero(t, { settings: WITH_AI, answers: COACH_SAYS('Keep it.') });
  await attachRing(page);
  await page.click('ask-exit-coach-btn');
  page.answer('POST /api/ask', httpStatus(500, { error: 'The AI is busy.' }));
  await ask(page, 'Where is the Grelwood?');
  assert.equal(page.el('ask-input').value, 'Where is the Grelwood?');
  assert.match(page.text('ask-coach-chips'), /Doom Loop/);
});

test('RC16 an item attached for one character is not sent with a question of another one', async (t) => {
  const page = await openAskAsHero(t, { builds: [savedBuild('Hero'), savedBuild('Mage')], answers: COACH_SAYS('Keep it.') });
  await attachRing(page);
  await tab(page, 'kb');
  await logs(page, login(), enter('Clearfell Encampment'), levelUp('Mage', 80));
  await tab(page, 'ask');
  assert.equal(page.visible('ask-coach-chips'), false);
  await ask(page, 'Should I keep this ring?');
  const sent = page.sent('POST /api/build/chat').at(-1);
  assert.deepEqual([sent.build.characterName, sent.attachments], ['Mage', []]);
});

test('RC16 the item goes as well when the other character logs in while Ask AI is open', async (t) => {
  const page = await openAskAsHero(t, { builds: [savedBuild('Hero'), savedBuild('Mage')], answers: COACH_SAYS('Keep it.') });
  await attachRing(page);
  await logs(page, login(), enter('Clearfell Encampment'), levelUp('Mage', 80));
  await ask(page, 'Should I keep this ring?');
  const sent = page.sent('POST /api/build/chat').at(-1);
  assert.deepEqual([sent.build.characterName, sent.attachments], ['Mage', []]);
});

test('RC16 saving one answer to the Knowledge Base says nothing about the next one', async (t) => {
  const page = await openAsk(t, { ai: ['First answer.', 'Second answer.'] });
  await ask(page, 'One?');
  const saving = page.hold('POST /api/kb/publish');
  await page.click('ask-save-kb-btn');
  assert.equal(page.el('ask-save-kb-btn').disabled, true, 'A second click would save it twice');
  await ask(page, 'Two?');
  await saving[0].go();
  assert.deepEqual([page.el('ask-save-kb-btn').disabled, page.text('ask-save-kb-btn')], [false, '★ Save to Knowledge Base'], 'RC15 called the second answer saved');
  assert.deepEqual(page.toasts.at(-1), ['Saved to Knowledge Base', 'One?'], 'RC15 named the wrong answer');
  await page.click('ask-save-kb-btn');
  await saving[1].fail(new TypeError('Failed to fetch'));
  assert.equal(page.el('ask-save-kb-btn').disabled, false, 'It can be tried again');
  await page.click('ask-save-kb-btn');
  await saving[2].go();
  assert.match(page.text('ask-save-kb-btn'), /Saved to Knowledge Base/);
  assert.deepEqual(page.sent('POST /api/kb/publish').map(({ body }) => body), ['First answer.', 'Second answer.', 'Second answer.']);
});

const breakNotes = (app) => fs.mkdirSync(path.join(app.userData, 'data', 'personal_notes.md'), { recursive: true });

test('RC16 an agent reply that could not be saved to the Knowledge Base can be saved by hand', async (t) => {
  const page = await openAsk(t, { settings: withAgent() });
  const answerNext = async (question, answer) => {
    await ask(page, question);
    await agentAnswers(page, openQuestions(page)[0].id, answer);
  };
  await answerNext('One?', 'First answer.');
  assert.deepEqual([page.el('ask-save-kb-btn').disabled, page.text('ask-save-kb-btn')], [true, '✓ Auto-Saved to Knowledge Base']);
  fs.rmSync(path.join(page.app.userData, 'data', 'personal_notes.md'));
  breakNotes(page.app);
  await answerNext('Two?', 'Second answer.');
  assert.deepEqual([page.el('ask-save-kb-btn').disabled, page.text('ask-save-kb-btn')], [false, '★ Save to Knowledge Base'], 'RC15 said it was saved');
});

test('RC16 a reply that arrived while the app was closed is not called saved when it is not', async (t) => {
  const page = await openAsk(t, {
    settings: withAgent(),
    beforeOpen: (app) => {
      breakNotes(app);
      const { id } = app.agentInbox.createQuestion({ feature: 'askAi', question: 'One?' });
      app.agentInbox.recordAnswer(id, { answer: 'First answer.', agentName: 'Codex' });
    },
  });
  await page.idle();
  assert.match(page.text('ask-last-answer-box'), /First answer\./);
  assert.equal(page.el('ask-save-kb-btn').disabled, false, page.text('ask-save-kb-btn'));
});

test('RC16 an agent that answers before its question is confirmed keeps its answer on screen', async (t) => {
  const page = await openAsk(t, { settings: withAgent() });
  const filed = page.hold('POST /api/ask');
  await ask(page, 'Who drops Headhunter?');
  // The hub has filed the question, but what it tells the page is still on the way.
  const reply = await post(page, '/api/ask', filed[0].body);
  await agentAnswers(page, reply.questionId, 'Any boss can.', { saveToKb: false });
  await filed[0].answer(reply);
  assert.match(page.text('ask-last-answer-box'), /Any boss can\./);
  assert.doesNotMatch(thread(page), /Sent to your Local Agent Inbox/, 'RC15 put the waiting message behind the answer');
  assert.deepEqual([page.el('ask-save-kb-btn').disabled, page.text('ask-save-kb-btn')], [false, '★ Save to Knowledge Base']);
  assert.equal(page.text('ask-status'), '');
});

const daysAgo = (days, seconds = 0) => new Date(Date.now() - days * 86400e3 + seconds * 1000).toISOString();
const chatStore = (active, archived = []) => new Map([[CHAT_KEY, JSON.stringify({ active, archived })]]);

test('RC16 an archived chat is found by its question and still names its sources', async (t) => {
  const page = await openAsk(t, {
    storage: chatStore([
      { role: 'user', text: 'Who drops Headhunter?', ts: daysAgo(3) },
      { role: 'assistant', badge: 'GEMINI', text: 'Any boss can.', ts: daysAgo(3, 5), sources: [{ title: 'poe2db', uri: 'https://poe2db.tw/us/Headhunter' }], searchEntryPoint: { suggestions: [{ title: 'headhunter drop', uri: 'https://www.google.com/search?q=headhunter+drop' }] } },
      { role: 'user', text: 'Where is the Titan?', ts: daysAgo(2) },
      { role: 'assistant', badge: 'GEMINI', text: 'In the third act.', ts: daysAgo(2, 5) },
      // The agent answered the first of two questions after the second one was asked.
      { role: 'user', text: 'How do I beat Doryani?', ts: daysAgo(1.5), questionId: 'q_1' },
      { role: 'user', text: 'What do charms do?', ts: daysAgo(1.4), questionId: 'q_2' },
      { role: 'assistant', badge: 'Codex', text: 'Stay close to him.', ts: daysAgo(1.3), sourceQuestionId: 'q_1' },
    ]),
  });
  await tab(page, 'kb');
  const cards = () => page.all('#kb-list .list-card').map((el) => el.textContent.replace(/\s+/g, ' ').trim()).filter((text) => /Archived Chat/.test(text));
  const find = async (text) => { await page.type('kb-search-input', text); return cards(); };
  assert.equal(cards().length, 3);

  const [found, ...others] = await find('headhunter');
  assert.deepEqual(others, []);
  assert.match(found, /You asked: Who drops Headhunter\?.*Any boss can\./, 'RC15 did not find it');
  assert.match(found, /headhunter drop.*poe2db/, 'RC15 left the sources and the Google suggestions out');
  assert.equal((await find('titan')).length, 1);
  assert.match((await find('doryani'))[0], /You asked: How do I beat Doryani\?.*Stay close to him\./);
  assert.deepEqual(await find('charms'), [], 'That question has no answer yet');
  assert.equal((await find('Any boss')).length, 1, 'Answers are searched as before');
  assert.deepEqual(await find('nothing like this'), []);
});

test('RC16 a Build Coach question in Ask AI gets the answer of the agent in the same place', async (t) => {
  const page = await openAskAsHero(t, { settings: withAgent() });
  await ask(page, 'Should I keep this ring?');
  const [{ id }] = openQuestions(page);
  assert.match(thread(page), /Local Agent Inbox/);
  await agentAnswers(page, id, 'Keep it for now.');
  assert.match(thread(page), /Keep it for now\./, 'RC15 showed the answer in the Build Advisor only');
  assert.doesNotMatch(thread(page), new RegExp(id), 'RC15 kept the waiting message');

  await agentAnswers(page, id, 'Sell it, prices went up.');
  assert.match(thread(page), /Sell it, prices went up\./);
  assert.doesNotMatch(thread(page), /Keep it for now\./, 'The corrected answer replaces the first one');

  // The answer is in the saved chat, and it is in the Build Coach chat of the character, too.
  assert.deepEqual(savedChat(page).active.filter((m) => m.role === 'assistant').map((m) => m.text), ['Sell it, prices went up.']);
  assert.ok(page.app.pobBridge.loadCharacterMemory('Hero').chatMessages.some((m) => /Sell it/.test(m.text)));
});

test('RC16 an answer of the agent that comes before the coach question is confirmed is not replaced by the waiting message', async (t) => {
  const page = await openAskAsHero(t, { settings: withAgent() });
  const filed = page.hold('POST /api/build/chat');
  await ask(page, 'Should I keep this ring?');
  const reply = await post(page, '/api/build/chat', filed[0].body);
  const [{ id }] = openQuestions(page);
  await agentAnswers(page, id, 'Keep it for now.');
  await filed[0].answer(reply);
  assert.match(thread(page), /Keep it for now\./);
  assert.doesNotMatch(thread(page), new RegExp(id));
});

/** Collects what the app reads aloud. */
const listen = (page) => {
  page.spoken = [];
  page.evaluate('window').speechSynthesis = { cancel() {}, speak: (words) => page.spoken.push(words.text) };
  page.evaluate('window').SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
};

test('RC16 "read answers out loud" reads the answer of the agent, not that the question was saved', async (t) => {
  const page = await openAsk(t, { settings: withAgent(), config: { voiceTldrEnabled: true } });
  listen(page);
  await ask(page, 'Where is the Titan?');
  assert.deepEqual(page.spoken, [], 'RC15 read "Question saved to your Local Agent Inbox"');
  const [{ id }] = openQuestions(page);
  await agentAnswers(page, id, 'In the Titan Grotto, act two.');
  assert.deepEqual(page.spoken, ['In the Titan Grotto, act two.']);

  const direct = await openAsk(t, { config: { voiceTldrEnabled: true } });
  listen(direct);
  await ask(direct, 'Where is the Titan?');
  assert.equal(direct.spoken.length, 1, 'With an API key it is read as before');

  const quiet = await openAsk(t, { settings: withAgent() });
  listen(quiet);
  await ask(quiet, 'Where is the Titan?');
  await agentAnswers(quiet, openQuestions(quiet)[0].id, 'In the Titan Grotto.');
  assert.deepEqual(quiet.spoken, []);
});

test('RC16 an answer is read aloud without its formatting marks', async (t) => {
  const page = await openAsk(t, { settings: withAgent(), config: { voiceTldrEnabled: true } });
  listen(page);
  await ask(page, 'Where is the Titan?');
  await agentAnswers(page, openQuestions(page)[0].id, '## The Titan\n\n**In the** `Titan Grotto`, act two.');
  assert.equal(page.spoken.length, 1);
  assert.doesNotMatch(page.spoken[0], /[#*`]/);
});

// With an OpenAI key the words appear while the player speaks. OpenAI sends the final text of a sentence last.
const LIVE = { 'POST /api/transcribe/realtime-token': { ok: true, clientSecret: 'a-short-lived-key' }, 'POST https://api.openai.com/v1/realtime/calls': 'v=0' };
const committed = (id) => ({ type: 'input_audio_buffer.committed', item_id: id });
const delta = (id, words) => ({ type: 'conversation.item.input_audio_transcription.delta', item_id: id, delta: words });
const completed = (id, transcript) => ({ type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript });

test('RC16 correcting live dictation keeps every word once, also when the final text differs from the first one', async (t) => {
  for (const { name, first, typed, final, wanted, next = null } of [
    { name: 'a number is written another way', first: 'I have five', typed: 'I have 5', final: 'I have five Divine Orbs', wanted: 'I have 5 Divine Orbs' },
    { name: 'the final text has the correction as well', first: 'I have five', typed: 'I have 5', final: 'I have 5 Divine Orbs', wanted: 'I have 5 Divine Orbs' },
    { name: 'the word was not complete yet', first: 'I have fi', typed: 'I have 5', final: 'I have five Divine Orbs', wanted: 'I have 5 Divine Orbs' },
    { name: 'the final text starts differently', first: 'where is the tight', typed: 'where is the Titan', final: 'Where is the Titan in act two', wanted: 'where is the Titan in act two' },
    { name: 'nothing follows', first: 'I have five', typed: 'I have 5', final: 'I have five', wanted: 'I have 5' },
    { name: 'the player emptied the field', first: 'I have five', typed: '', final: 'I have five', wanted: '' },
    { name: 'the next sentence is not touched', first: 'I have five', typed: 'I have 5', final: 'I have five orbs', next: 'what now', wanted: 'I have 5 orbs what now' },
  ]) {
    const page = await openAsk(t, { config: { jitSeen: { screenCapture: true, voiceDictation: true } }, answers: LIVE });
    await page.click('mic-btn');
    await page.advance(3000);
    const hear = async (...events) => { for (const event of events) page.calls.at(-1).hear(event); await page.idle(); };
    await hear(committed('one'), delta('one', first));
    assert.equal(page.el('ask-input').value, first, name);
    await page.type('ask-input', typed);
    await hear(completed('one', final));
    if (next) await hear(committed('two'), completed('two', next));
    assert.equal(page.el('ask-input').value.trim(), wanted, name);
    page.close();
  }
});

test('RC16 every build code of a Build Coach answer can be copied by itself', async (t) => {
  const codes = [{ label: 'More damage', code: 'eNAAA' }, { label: 'More life', code: 'eNBBB' }];
  let answer = { ok: true, reply: 'Two trees.', pobShareCode: 'eNAAA', pobShareCodes: codes };
  const page = await openAskAsHero(t);
  page.evaluate('window').POE2_BUILD_COACH_BRIDGE.askDirect = async () => answer;
  await ask(page, 'Should I respec my passives?');
  const buttons = () => page.all('.ask-coach-copy-pob-btn');
  assert.deepEqual(buttons().map((btn) => btn.textContent.match(/: (.*)$/)?.[1]), ['More damage', 'More life'], 'RC15 offered one code without a name');
  await page.click(buttons()[1]);
  assert.equal(await page.app.clipboard.api.readText(), 'eNBBB');

  answer = { ok: true, reply: 'One tree.', pobShareCode: 'eNCCC' };
  await ask(page, 'And with more spirit?');
  await page.click(buttons().at(-1));
  assert.equal(await page.app.clipboard.api.readText(), 'eNCCC');
  assert.equal(buttons().length, 3);
});

test('RC16 a recommended main skill selects the skill group that Build Coach meant', async (t) => {
  const { parsePobXml } = require('../hub/pob-parser');
  const twoSparks = savedBuild('Hero', { build: parsePobXml(pobXml({ name: 'Hero' }).replace('Orb of Storms', 'Spark'), { overrideCharacterName: 'Hero' }) });
  const page = await openAskAsHero(t, { builds: [twoSparks], answers: COACH_SAYS('Use the other Spark.', { recommendedMainSkills: { skillNames: ['Spark'], socketGroupIndices: [2] } }) });
  await ask(page, 'Which skill should I use as my main damage skill?');
  await page.click(page.all('.ask-coach-fix-skills-btn')[0]);
  assert.deepEqual(page.app.pobBridge.loadCharacterMemory('Hero').playstyle.selectedSkillGroups, [2], 'RC15 took the first Spark');
});

const note = (heading, body) => ({ heading, body, sourceFile: 'personal_notes' });
const kbCards = (page) => page.all('#kb-list .list-card-title').map((el) => el.textContent);

test('RC16 the Knowledge Base always shows what the search field says', async (t) => {
  const all = { entries: [note('Titan', 'Slow.'), note('Doryani', 'Fast.')] };
  const page = await openPage(t, { settings: withAgent(), answers: { 'GET /api/kb': all, 'GET /api/kb/search': ({ q } = {}) => ({ results: all.entries.filter((e) => new RegExp(q || 'Titan', 'i').test(e.heading)) }) } });
  await page.receive('overlay:open-drawer', { tab: 'kb' });
  assert.deepEqual(kbCards(page), ['Titan', 'Doryani']);
  await page.type('kb-search-input', 'titan');
  assert.deepEqual(kbCards(page), ['Titan']);
  await tab(page, 'ask');
  await ask(page, 'Where is the Titan?');
  await tab(page, 'kb');
  assert.deepEqual([page.el('kb-search-input').value, kbCards(page)], ['titan', ['Titan']], 'RC15 listed everything under the search text');
  await agentAnswers(page, openQuestions(page)[0].id, 'In the Titan Grotto.');
  assert.deepEqual(kbCards(page), ['Titan']);

  // The answer to the first letters comes after the one to the whole word, or fails.
  for (const end of [(held) => held.answer({ results: all.entries }), (held) => held.fail(new TypeError('Failed to fetch'))]) {
    const held = page.hold('GET /api/kb/search');
    await page.type('kb-search-input', 't');
    await page.type('kb-search-input', 'titan');
    await held[1].answer({ results: [all.entries[0]] });
    await end(held[0]);
    held.stop();
    assert.deepEqual(kbCards(page), ['Titan']);
  }
  await page.type('kb-search-input', '');
  assert.deepEqual(kbCards(page), ['Titan', 'Doryani']);
});

/** The answer of the AI as the player sees it. */
async function answered(t, ...answers) {
  const page = await openAsk(t, { ai: answers });
  await ask(page, 'How?');
  return page;
}
const inAnswer = (page, selector) => page.all(`#ask-chat-thread ${selector}`);

test('RC16 numbered steps go on counting after sub-points', async (t) => {
  const page = await openAsk(t, { ai: [
    '1. Go to town\n   - sell\n   - craft\n2. Buy a ring\n   - a cheap one\n3. Put it on',
    '1. Go to town\n- sell\n1. Buy a ring\n- a cheap one\n1. Put it on',
    'First:\n1. One\n2. Two\n\nThen:\n1. Three\n2. Four',
  ] });
  const starts = () => inAnswer(page, 'ol').map((el) => el.getAttribute('start') || '1');
  await ask(page, 'How?');
  assert.deepEqual(starts(), ['1', '2', '3'], 'RC15 numbered every step 1');
  await ask(page, 'And then?');
  assert.deepEqual(starts().slice(3), ['1', '2', '3']);
  await ask(page, 'And then?');
  assert.deepEqual(starts().slice(6), ['1', '1'], 'Another list starts from 1 again');
});

test('RC16 calculations keep their multiplication signs, and emphasis still works', async (t) => {
  const page = await answered(t, 'You deal 300*1.2*1.4 = 504 damage, or 2 * 3 * 4.\n\nThat is *really* **much**, (*about* 5*5*5).');
  assert.match(thread(page), /300\*1\.2\*1\.4 = 504 damage, or 2 \* 3 \* 4\./, 'RC15 showed 3001.21.4');
  assert.match(thread(page), /That is really much, \(about 5\*5\*5\)\./);
  assert.deepEqual([inAnswer(page, 'em').map((el) => el.textContent), inAnswer(page, 'strong').map((el) => el.textContent).filter((text) => text === 'much')], [['really', 'about'], ['much']]);
});

test('RC16 tables, links and code in an answer are readable', async (t) => {
  const page = await answered(t, [
    '| Gem | Level |', '|:---|---:|', '| **Spark** | 16 |', '| Orb of Storms | 14 | spare |', '',
    'Copy `"!cannot reg"` or read [the wiki](https://www.poe2wiki.net/wiki/Spark_(gem)).', '```', 'a * b * c', '```', '<img src=x onerror=alert(1)> [bad](javascript:alert(1))',
  ].join('\n'));
  assert.deepEqual(inAnswer(page, 'th').map((el) => el.textContent), ['Gem', 'Level'], 'RC15 showed the bars');
  assert.deepEqual(inAnswer(page, 'td').map((el) => el.textContent), ['Spark', '16', 'Orb of Storms', '14 | spare']);
  assert.deepEqual(inAnswer(page, 'code').map((el) => el.textContent), ['"!cannot reg"']);
  assert.deepEqual(inAnswer(page, 'pre').map((el) => el.textContent), ['a * b * c']);
  assert.deepEqual(inAnswer(page, 'img'), []);
  const links = inAnswer(page, 'a');
  assert.deepEqual(links.map((el) => el.textContent), ['the wiki']);
  await page.click(links[0]);
  assert.deepEqual(page.app.opened, ['https://www.poe2wiki.net/wiki/Spark_(gem)']);
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
require('./helpers/isolated-env');

const {
  answerQuestion, consolidateBuildMemory, filterCiShoppingPlan, isForbiddenCiLifeProse, looksLikeMalformedStructuredJson,
  offlineMemoryOps, parseStructuredCoachJson, runPublicModelCouncil,
} = require('../hub/ai');
const { KnowledgeBase } = require('../hub/kb');
const { redactText } = require('../hub/privacy-sanitizer');
const { DiagnosticLogRecorder } = require('../overlay/diagnostic-log');
const { startMainApp } = require('./helpers/main-app');

const checkTable = (rows, classify, expected, label) => {
  const wrong = rows.flatMap((row) => [...new Set([row, row.replace(/'/g, '\u2019')])]).filter((row) => classify(row) !== expected);
  assert.deepEqual(wrong, [], `${label} (${wrong.length} wrong)`);
};

test('RC15 Chaos Inoculation: a Body Rune outside the wand is Life advice, however the second slot is linked', () => {
  const ring = ['gloves', 'body armour', 'helmet', 'boots', 'belt', 'shield'];
  const caster = ['wand', 'staff'];
  const forward = [
    'Put Body Runes in your {a}, then your {b}.', 'Put Body Runes in your {a} and then your {b}.', 'Put Body Runes in your {a}, then in your {b}.', 'Put Body Runes in your {a} plus your {b}.',
    'Put Body Runes in your {a} as well as your {b}.', 'Put Body Runes in your {a}, followed by your {b}.', 'Put Body Runes in your {a}, your {b} too.', 'Put Body Runes in your {a}. Then your {b}.',
    'Put Body Runes in your {a}. Do the same with your {b}.', 'Socket a Body Rune in the {a} and another in the {b}.', 'Put a Body Rune in your {a}. Your {b} should get one too.',
    'Body Runes go in the {a} first and the {b} next.', 'Put Body Runes in your {a}, which gives Energy Shield, then in your {b}.', 'Put 2x Body Rune in your {a}, then 2x in your {b}.',
    'In your {a} and then your {b}, put a Body Rune.', 'First the {a}, then the {b}: a Body Rune each.',
  ];
  const fill = (rows, slots) => rows.flatMap((row) => slots.map(([a, b]) => row.replace('{a}', a).replace('{b}', b)));
  const mixed = caster.flatMap((weapon) => ring.flatMap((armour) => [[weapon, armour], [armour, weapon]]));
  checkTable(fill(forward, mixed), isForbiddenCiLifeProse, true, 'gives Life');
  checkTable(fill(forward, [['wand', 'staff'], ['staff', 'wand']]), isForbiddenCiLifeProse, false, 'gives Energy Shield');
  const otherTask = [
    'Put Body Runes in your {a}, then look for a better {b}.', 'Put Body Runes in your {a}, then Iron Runes in your {b}.', 'Put Body Runes in your {a}, not in your {b}.', 'Put a Body Rune in your {a}, then upgrade your {b}.',
    'Put a Body Rune in the {a}. Your {b} needs fire resistance.', 'Move the Body Rune from your {b} to your {a}.', 'Use the Body Rune in your {a} rather than in your {b}.', 'Put a Body Rune in the {a} and leave the {b} alone.',
    'The {a} gets a Body Rune, the {b} gets an Iron Rune.', 'After the {b}, put a Body Rune in your {a}.',
  ];
  checkTable(fill(otherTask, caster.flatMap((weapon) => ring.map((armour) => [weapon, armour]))), isForbiddenCiLifeProse, false, 'only the weapon gets the rune');
  // The second slot gets another rune, or more of the same one, in every kind of clause.
  const starts = ['Put a Body Rune in your {a}', 'Your {a} can take a Body Rune', 'Body Rune in the {a}', 'Your {a} has an empty socket: Body Rune gives Energy Shield there'];
  const joints = ['; ', ', ', ', and ', ', while ', ', whereas ', ' and '];
  const link = (clauses) => fill(starts.flatMap((start) => [...joints.map((joint) => [joint, (clause) => clause]), ['. ', (clause) => clause.replace(/^./, (ch) => ch.toUpperCase())]]
    .flatMap(([joint, write]) => clauses.map((clause) => `${start}${joint}${write(clause)}.`))), [['wand', 'gloves'], ['staff', 'body armour']]);
  checkTable(link([
    'the {b} gets an Iron Rune', 'the {b} should get Desert Runes', 'for the {b}, an Iron Rune is the better choice', 'in the {b}, use a Storm Rune', 'for your {b} a Storm Rune', 'an Iron Rune goes in the {b}',
    'the {b} takes a Soul Core of Tacati', 'for the {b}, look for cold resistance',
  ]), isForbiddenCiLifeProse, false, 'the second slot gets something else');
  checkTable(link([
    'the same rune in your {b} is even better', 'any spare ones go into your {b}', 'put the leftovers in your {b}', 'extras go in the {b}', 'the remaining ones belong in the {b}', 'the {b} gets the same rune',
    'your {b} can take one too', 'the extra runes go in the {b}',
  ]), isForbiddenCiLifeProse, true, 'the second slot gets the same rune');
  checkTable(fill([
    'Body Runes go into the {a}, with any spare ones going into your {b}.', 'Next the {b}: they get a Body Rune, just like the {a}.', 'Now the {b}. It gets a Body Rune too.', 'Put Body Runes in your {a} and {b}, an Iron Rune in your belt.',
    'Put a Body Rune in your {b}, an Iron Rune is too weak there.', 'For the {b}, a Body Rune; for the {a}, an Iron Rune.', 'Put a Body Rune in the {a}. For the {b}, use one too.',
  ], mixed.filter(([a]) => caster.includes(a))), isForbiddenCiLifeProse, true, 'gives Life');
  checkTable(fill([
    'Your {b} is fine. The {a} is next: it gets a Body Rune.', 'The {b} gets an Iron Rune, and the {a} gets a Body Rune.', 'For the {b}, an Iron Rune; for the {a}, a Body Rune.', 'Put an Iron Rune in the {b}, and put a Body Rune in the {a}.',
    'Body Rune in the {a}; the other rune in the {b} is an Iron Rune.',
  ], mixed.filter(([a]) => caster.includes(a))), isForbiddenCiLifeProse, false, 'only the weapon gets the rune');
  assert.equal(isForbiddenCiLifeProse('Then your gloves get a Body Rune as well.', { slotContext: 'Wand' }), true, 'The slot in the text counts, not the slot of the card');
  assert.equal(isForbiddenCiLifeProse('| Slot | Rune |\n|---|---|\n| Wand | Body Rune |\n| Gloves | Iron Rune |'), false);
  assert.equal(isForbiddenCiLifeProse('| Slot | Rune |\n|---|---|\n| Gloves | Body Rune |'), true);
});

test('RC15 Chaos Inoculation: the plan summary loses mixed-slot Body Rune advice and keeps good advice', () => {
  const filtered = (summary) => {
    const plan = { summary, recommendedOption: 'A', shoppingOptions: { A: { title: 'Upgrades', items: [{ slot: 'Ring', title: 'Ring', targetStats: ['+40% to Fire Resistance'] }] } } };
    filterCiShoppingPlan(plan);
    return plan;
  };
  const bad = filtered('Put Body Runes in your wand, then your gloves.');
  assert.doesNotMatch(bad.summary, /gloves/);
  assert.match(bad.ciFilterNotice, /Chaos Inoculation/);
  for (const summary of ['Put Body Runes in your wand, then your staff.', 'Put Body Runes in your wand, then look for gloves with Energy Shield.', 'A Body Rune goes in the wand, not in the gloves.']) {
    const good = filtered(summary);
    assert.deepEqual([good.summary, good.ciFilterNotice], [summary, undefined]);
  }
});

test('RC15 Chaos Inoculation: advice about others, comparisons and verdicts are read by their meaning', () => {
  checkTable([
    'Your minions die too quickly; give them more life with a support gem.',
    'Best upgrade: a body armour with 400+ Energy Shield in place of the 180-life chest.',
    'The belt has 110 life and 30% lightning resistance; only the lightning resistance helps you.',
    'The boss drains life, so stand back when she channels.',
    'A Jiquani core fits a life build, not yours.',
    'Your wand has an open socket. Use a Body Rune.',
  ], isForbiddenCiLifeProse, false, 'must be kept');
  checkTable([
    'Make life your first priority on armour pieces.', 'You keep dying because you have too little life.', 'Do not put the Body Rune in your wand. Put it in your gloves.',
    'Which slots get Body Runes? Wand, then gloves.', 'Once the wand has its Body Rune, give the gloves one too.',
  ], isForbiddenCiLifeProse, true, 'must be removed');
});

test('RC15 Chaos Inoculation: Life of companions and allies stays on the shopping list, the player\'s own does not', () => {
  const plan = {
    recommendedOption: 'A',
    shoppingOptions: { A: { title: 'Upgrades', items: [{
      slot: 'Sceptre', title: 'Sceptre',
      targetStats: ['Companions have 40% increased maximum Life', 'Allies in your Presence Regenerate 12 Life per second', '+80 to maximum Life', 'Companions have 10% increased maximum Life and +80 to maximum Life', 'Regenerate 1% of your maximum Life per second'],
    }] } },
  };
  filterCiShoppingPlan(plan);
  assert.deepEqual(plan.shoppingOptions.A.items[0].targetStats, ['Companions have 40% increased maximum Life', 'Allies in your Presence Regenerate 12 Life per second']);
});

const goodAnswer = '{"answer":"Keep Spark","clarifyingQuestions":[]}';
const otherAnswer = '{"answer":"Drop Spark"}';

test('RC15 Coach JSON: brackets in the prose around an answer do not discard it, a second answer still does', () => {
  for (const reply of [
    `${goodAnswer}\nNote: assumes {"enemyLevel": 80}.`, `Checked ["Spark"]. ${goodAnswer}`, `Range (100, 200] ES. ${goodAnswer}`, `Range [100, 200) ES. ${goodAnswer}`, `Range [100%, 200%) ES. ${goodAnswer} [end]`,
    `{"enemyLevel": 80}\n${goodAnswer}`, `Gems {Spark, Arc}: ${goodAnswer}`, `Compared [{"slot":"Ring"}] first. ${goodAnswer}`, `Smile :} ${goodAnswer}`, `Assumes {level: 80}. ${goodAnswer}`,
    `${goodAnswer} See also ["x"] and {"a": {"b": [1]}}.`,
  ]) assert.equal(parseStructuredCoachJson(reply)?.answer, 'Keep Spark', `must be accepted: ${reply}`);
  for (const reply of [
    `${goodAnswer} or {"result":${otherAnswer}}`, `${goodAnswer} or ["x", ${otherAnswer}]`, `Note {"a": ${otherAnswer}} ${goodAnswer}`, `Reply: ["{\\"answer\\":\\"x\\"}"] ${goodAnswer}`, `${goodAnswer} {answer: "Drop"}`,
    `"simRequests":[{"kind":"x"}]} ${goodAnswer}`, `"level": 80} ${goodAnswer}`, `"clarifyingQuestions":["a"] ${goodAnswer}`, `{"data":${goodAnswer}}`, `[[${goodAnswer}]]`, `Plan: [100, ${goodAnswer}`,
    `["draft"] ${goodAnswer}`, `${goodAnswer} ["another","payload"]`,
  ]) {
    assert.equal(parseStructuredCoachJson(reply), null, `must be refused: ${reply}`);
    assert.equal(looksLikeMalformedStructuredJson(reply), true, `must not be shown to the player as text: ${reply}`);
  }
});

test('RC15 Coach JSON: raw line breaks and a trailing comma are read, broken quotes are not guessed', async () => {
  assert.deepEqual(parseStructuredCoachJson('{"answer":"Line one\nLine two\tend","clarifyingQuestions":[\n{"question":"a, ]\r\nb"},\n],}'), {
    answer: 'Line one\nLine two\tend', clarifyingQuestions: [{ question: 'a, ]\r\nb' }],
  });
  for (const reply of ['{"answer":"Keep "Spark" now"}', '{"answer":"Keep Spark",,}', '{"answer":"a" "simRequests":[]}', '{"answer":"cut off\n', `[${goodAnswer},]`]) assert.equal(parseStructuredCoachJson(reply), null, reply);

  const run = (text) => runPublicModelCouncil({
    cfg: { aiMode: 'api', aiProvider: 'gemini', apiKeys: { gemini: 'synthetic-test-placeholder' }, modelCouncil: { slotCount: 1, slots: [{ provider: 'gemini', model: 'gemini-2.5-flash' }] } },
    systemPrompt: 's', userPrompt: 'u', expectJson: true,
    fetchImpl: async () => ({ ok: true, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] }) }),
  });
  assert.equal(parseStructuredCoachJson((await run(`Checked ["Spark"]. {"answer":"Keep\nSpark",}`)).text).answer, 'Keep\nSpark');
});

const userMessages = (...texts) => texts.map((text) => ({ role: 'user', text }));
const retires = ([saved, says]) => offlineMemoryOps({ decisions: [{ id: 'dec_0', topic: 'general', statement: `Player said: ${saved}`, status: 'active' }] }, userMessages(says)).some((op) => op.op === 'retire');

test('RC15 offline memory: a preference stays when the player only repeats what they gave up for it', () => {
  assert.deepEqual([
    ['I want Energy Shield instead of Life', "I don't want Life anymore"], ['I prefer Energy Shield over Life', 'I no longer want Life'], ["I'm switching from Life to Energy Shield", "I don't want Life anymore"],
    ['I want Energy Shield instead of Life', "I still want Energy Shield, I don't want Life anymore."], ["I'm going Energy Shield rather than Life", "I'm going Energy Shield instead of Life"],
    ['I want Energy Shield instead of Life', 'I changed my mind about Life'], ["I'm going spear, not bow", "I don't want to play bow anymore"],
  ].filter(retires), []);
  const givenUp = [
    ['I prefer Energy Shield over Life', 'I no longer want Energy Shield'], ["I'm going spear, not bow", "I don't want to play spear anymore"], ["I'm going spear instead of bow", "I'm going bow"],
    ["I'm dropping bow", "I'm going bow"], ["I'm going bow", "Instead of bow I'm going spear"], ['I want Mind over Matter', 'I no longer want Mind over Matter'],
  ];
  assert.deepEqual(givenUp.filter((row) => !retires(row)), []);
});

test('RC15 offline memory: a level does not hide a contradiction, and one boss does not end a decision', () => {
  const givenUp = [
    ["I'm going CI at level 70.", "I'm not going CI."], ["I'm going CI at 70", "I'm not going CI"], ['My plan is to go CI at level 80.', "I'm not going CI."], ["I'm going CI once I hit level 70", "I'm not going CI at all"],
    ["I'm not going CI.", "I'm going CI at level 70."], ['I want 3 buttons', "I don't want 3 buttons"], ["I'm going bow", "I'm dropping bow for spear"],
  ];
  assert.deepEqual(givenUp.filter((row) => !retires(row)), []);
  assert.deepEqual([
    ["I'm going CI at level 70", "I'm not going CI at level 60"], ["I'm going CI", "I'm not going CI at level 70"], ['I want to farm tier 15 maps', 'I no longer want to farm tier 16 maps'], ['I want 3 buttons', "I don't want 5 buttons"],
    ["I'm going bow", "I'll drop bow for this one boss"], ["I'm going bow", "I'm switching from bow to spear for this one boss"], ["I'm going bow", "For this one boss I'm dropping bow."], ["I'm going bow", "I'm dropping bow for the next boss"],
    ["I'm going bow", "I'll drop bow for the final boss."],
  ].filter(retires), []);
  const added = (text) => offlineMemoryOps({ decisions: [] }, userMessages(text)).map((op) => op.statement);
  assert.deepEqual(added("I'll drop bow for this one boss"), [], 'An exception is no decision');
  assert.deepEqual(added("I'm going bow for this league"), ["Player said: I'm going bow for this league"]);
});

test('RC15 offline memory: a decision that was replaced counts again once the player says it again', async () => {
  const decision = (id, statement, supersededBy, updatedAt) => ({ id, topic: 'skill', statement, status: supersededBy ? 'superseded' : 'active', supersededBy, createdAt: updatedAt, updatedAt });
  const say = async (text, at, last = decision('dec_crossbow', "Player said: I'm going crossbow", null, '2026-01-03T00:00:00.000Z')) => {
    const result = await consolidateBuildMemory({
      characterName: 'Example', chatMessages: [{ role: 'user', text, at }],
      existingMemory: { memorySchemaVersion: 2, decisions: [
        decision('dec_bow', "Player said: I'm going bow", 'dec_spear', '2026-01-02T00:00:00.000Z'), decision('dec_spear', "Player said: I'm going spear", last.id, '2026-01-03T00:00:00.000Z'), last,
      ] },
      fetchImpl() { throw new Error('offline consolidation must not use the network'); },
    });
    return { active: result.decisions.filter((d) => d.status === 'active').map((d) => d.id), decisions: result.decisions };
  };
  const later = '2026-02-01T00:00:00.000Z';
  const again = await say("I'm going bow", later);
  assert.deepEqual(again.active, ['dec_bow']);
  assert.equal(again.decisions.find((d) => d.id === 'dec_crossbow').supersededBy, 'dec_bow');
  assert.deepEqual((await say("I'm going back to bow", later)).active, ['dec_bow'], 'Other words, same decision');
  assert.deepEqual((await say("I'm going bow", '2026-01-01T12:00:00.000Z')).active, ['dec_crossbow'], 'Said before it was replaced');
  assert.deepEqual((await say("I'm going bow", undefined)).active, ['dec_crossbow'], 'Nobody knows when it was said');
  const goals = decision('dec_goals', 'Character goals updated (2026-01-03): Economy: ssf', null, '2026-01-03T00:00:00.000Z');
  assert.deepEqual((await say("I'm going bow", later, goals)).active.sort(), ['dec_bow', 'dec_goals'], 'Saved character goals are user-owned');
});

function openKnowledgeBase(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-rc15-coach-text-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return new KnowledgeBase(path.resolve(__dirname, '../kb'), path.join(dir, 'notes.md'));
}

test('RC15 Knowledge Base: a local answer holds the fact asked for, wherever the player stands', async (t) => {
  const kb = openKnowledgeBase(t);
  // What the answer must name; null means the notes do not know it.
  const facts = {
    'fire resistance': /Blackjaw/, 'cold resistance': /Beira/, 'lightning resistance': /Garukhan/, 'maximum mana': /Navali/, 'stun threshold': /Servi/, '+40 spirit': /Gemcrust/, 'salvage bench': /Renly/,
    'chaos resistance': null, 'maximum energy shield': null, 'maximum fire resistance': null, 'life regeneration': null, 'movement speed': null,
  };
  const wrong = [];
  for (const [fact, source] of Object.entries(facts)) {
    for (const ask of ['Where do I get permanent #?', 'Which quest gives permanent #?', 'Where can I find the permanent # buff?']) {
      for (const zone of [null, 'Clearfell', 'Keth', 'The Azak Bog', 'Isle of Kin']) {
        const question = ask.replace('#', fact);
        const hits = kb.selectAutoAnswerHits(question, { zone });
        if (hits.length && !(source && source.test(hits.map((hit) => hit.body).join('\n')))) wrong.push(`${question} (${zone}) -> ${hits[0].heading}`);
      }
    }
  }
  assert.deepEqual(wrong, []);
  for (const zone of ['Isle of Kin', 'The Venom Crypts']) {
    for (const q of ['Where do I get permanent maximum mana?', 'Which quest gives permanent maximum mana?']) {
      assert.match(kb.selectAutoAnswerHits(q, { zone })[0]?.body || '', /Navali's Rest.*The Silent Hall.*Eye of Hinekora.*\+5%.*Maximum Mana/);
    }
    assert.match(kb.selectAutoAnswerHits('Where do I get permanent stun threshold?', { zone })[0]?.body || '', /Servi's Venom Draught.*25% Stun Threshold/);
  }
  assert.deepEqual(kb.selectAutoAnswerHits('Where do I get permanent stun threshold in Act 4?'), []);
  assert.match(kb.selectAutoAnswerHits('Where do I get permanent fire resistance?', { zone: 'Keth' })[0].body, /Blackjaw.*\+10% Fire Resistance/);
  assert.equal(kb.selectAutoAnswerHits('Where do I get permanent spirit?', { zone: 'Freythorn' })[0].zone.includes('Freythorn'), true, 'The nearest of several right answers');
  assert.deepEqual(kb.selectAutoAnswerHits('What permanent buffs are not in Act 1?'), []);

  let calls = 0;
  const reply = await answerQuestion({
    question: 'Where do I get permanent chaos resistance?', zone: 'Keth', kb, cfg: { aiMode: 'api', aiProvider: 'gemini', apiKeys: { gemini: 'synthetic-test-placeholder' }, aiModels: {} },
    fetchImpl: async () => { calls += 1; return { ok: true, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Live answer' }] } }] }) }; },
  });
  assert.deepEqual([reply.answer, calls], ['Live answer', 1]);
});

test('RC15 Knowledge Base: what this player still misses is a question for the AI', (t) => {
  const kb = openKnowledgeBase(t);
  const answered = (question) => kb.selectAutoAnswerHits(question).length > 0;
  checkTable([
    'which Act 1 permanent buffs are missing from my checklist', 'Which Act 1 permanent buffs are missing?', 'remaining permanent buffs on my Act 1 list', 'Which permanent buffs in Act 1 are unclaimed on my tracker?',
    'Show the Act 3 permanent buffs still missing on my list', 'What Act 1 permanent buffs are left?', 'My Act 1 permanent buffs checklist',
  ], answered, false, 'personal');
  checkTable(['Where do I turn in the Gembloom Skull?', 'What are the permanent buffs in Act 3?', 'What are the options of the Venom Draught?'], answered, true, 'the same for every player');
});

test('RC15 diagnostic log: no part of a character name is left where a text was cut', () => {
  const visible = [];
  for (const name of ['Zorblaxia', 'Zor_Blax', '\u00c9lowyn', 'Vex Moor Frostweaver']) {
    for (let lead = 285; lead <= 330; lead += 1) {
      for (const [start, wrap] of [[lead, (text) => text], [lead + 480, (note) => ({ note })]]) {
        const recorder = new DiagnosticLogRecorder();
        recorder.record('error', 'shop:error', wrap(`${'- '.repeat(start / 2)}${start % 2 ? '-' : ''}${name} ${'was not found '.repeat(8)}`));
        const { text } = recorder.buildBundle({ knownNames: [name] });
        if (text.toLowerCase().includes(name.slice(0, 3).toLowerCase())) visible.push(`${name} at ${start}`);
      }
    }
  }
  assert.deepEqual(visible, []);
});

test('RC15 diagnostic log: a name that an older version cut in half is removed as well', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-rc15-coach-text-log-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const persistPath = path.join(dir, 'events.json');
  const detail = `${'- '.repeat(157)}Zorbla`;
  assert.equal(detail.length, 320);
  fs.writeFileSync(persistPath, JSON.stringify({ events: [{ ts: '2026-11-01T10:00:00.000Z', source: 'error', action: 'shop:error', detail }] }));
  const { text, bundle } = new DiagnosticLogRecorder({ persistPath }).buildBundle({ knownNames: ['Zorblaxia'] });
  assert.equal(bundle.recentActions.length, 1);
  assert.doesNotMatch(text, /zorb/i);
});

test('RC15 a build file without a folder loses its whole name, and the message around it stays', () => {
  for (const [text, expected] of [
    ['could not read My Hero Build.xml', 'could not read <BUILD_FILE>'], ['My Hero Build.xml', '<BUILD_FILE>'], ['Mary Ann.xml is broken', '<BUILD_FILE> is broken'], ['exported fire and ice.build today', 'exported <BUILD_FILE> today'],
    ['saved to the file Mary Ann.xml, then stopped', 'saved to the file <BUILD_FILE>, then stopped'], ['Loaded Mary Ann.xml and Second Hero.xml', 'Loaded <BUILD_FILE> and <BUILD_FILE>'], ['Mary (Frost Mage).xml', '<BUILD_FILE>'],
    ['opened Mary [old] v2.xml', 'opened <BUILD_FILE>'], ["cannot open 'Mary O'Brien.xml'", "cannot open <BUILD_FILE>'"], ['It failed. Mary Is Dead.xml was next', 'It failed. <BUILD_FILE> was next'], ['Act 3/Mary Ann.xml', 'Act 3/<BUILD_FILE>'],
    ['could not read Settings.xml', 'could not read Settings.xml'], ['the file manifest.xml is missing', 'the file manifest.xml is missing'], ['Save .build File failed', 'Save .build File failed'],
  ]) {
    assert.equal(redactText(text), expected);
    assert.equal(redactText(expected), expected, 'A second cleaning changes nothing');
  }
});

test('RC15 ordinary words after "basic" are no password, a real login still is', () => {
  for (const text of ['basic resistances', 'Basic Resistances are low.', 'a basic understanding', 'basic crit/evasion', 'BASIC RESISTANCES']) assert.equal(redactText(text), text);
  for (const [text, expected] of [
    ['Authorization: Basic abcdefghijkl', 'Authorization: Basic [redacted]'], ['"authorization":"Basic abcdefghijkl"', '"authorization":"Basic [redacted]"'], ['Basic dXNlcjpwYXNz', 'Basic [redacted]'],
    ['basic dXNlcjpwYXNzd29yZA==', 'basic [redacted]'], ['Bearer abcdefghijkl', 'Bearer [redacted]'],
  ]) assert.equal(redactText(text), expected);
});

test('RC15 without a known character the diagnostic log does not claim a build for the current one', async (t) => {
  const build = { characterName: 'Zorblax', className: 'Sorceress', level: 80, saveRev: 1, parserVersion: 2, pobQuestBuffs: [], importedAt: '2026-12-01T10:00:00.000Z', equipped: {}, skills: [] };
  const app = await startMainApp(t, { files: { 'builds/Zorblax.json': build } });
  const status = async (rendererState) => {
    const { hasSavedBuild, hasBuildForCurrentCharacter } = (await app.invoke('overlay:get-diagnostic-log', rendererState)).bundle.runtime.pobStatus;
    return [hasSavedBuild, hasBuildForCurrentCharacter];
  };
  assert.deepEqual(await status({}), [true, false]);
  assert.deepEqual(await status({ characterName: 'Zorblax' }), [true, true]);
  assert.deepEqual(await status({ characterName: 'Vexmoor' }), [true, false]);
});

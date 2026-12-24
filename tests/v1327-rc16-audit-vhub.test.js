'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const isolated = require('./helpers/isolated-env');

const { AgentInboxManager } = require('../hub/agent-inbox');
const { KnowledgeBase } = require('../hub/kb');
const { createLocalHubServer } = require('../hub/server');

/** The real notes that come with the app, and no personal ones yet. */
function emptyKnowledgeBase() {
  const dir = fs.mkdtempSync(path.join(isolated.root, 'vhub-'));
  return { dir, kb: new KnowledgeBase(path.join(__dirname, '../kb'), path.join(dir, 'personal_notes.md')) };
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** The real hub. `answer(url)` stands in for the internet. */
async function startHub(t, settings, answer) {
  const realFetch = globalThis.fetch;
  const fakeFetch = async (input, init) => {
    const url = String(input?.url || input);
    return url.startsWith('http://127.0.0.1') ? realFetch(input, init) : answer(url);
  };
  t.mock.method(globalThis, 'fetch', fakeFetch);
  const dir = fs.mkdtempSync(path.join(isolated.root, 'vhub-'));
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir);
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ agentInboxDir: path.join(dir, 'inbox'), ...settings }));
  const hub = createLocalHubServer({ dataDir, watchAnswers: false, fetchImpl: fakeFetch });
  await new Promise((resolve) => hub.server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { hub.server.closeAllConnections(); hub.server.close(resolve); }));
  return async (route, body) => (await realFetch(`http://127.0.0.1:${hub.server.address().port}${route}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })).json();
}

const BUILD = { characterName: 'Hero', level: 85, className: 'Sorceress', mainSkillName: 'Spark', skills: [], stats: { life: 2200, fireRes: 75, coldRes: 75, lightningRes: 75 }, equipped: { Belt: { name: 'Old Belt', baseType: 'Rawhide Belt', rarity: 'RARE' } } };

test('RC16 a question about bonuses in all Acts gets no note about another character', () => {
  const { kb } = emptyKnowledgeBase();
  const save = (title, characterName) => kb.publishEntry({ title, body: `- Permanent armour bonuses for ${characterName}.`, tags: ['agent-answer'], characterName });
  save('Act 3 permanent armour bonuses', 'Mage');
  save('Act 4 permanent armour bonuses', 'Ranger');
  save('Endgame permanent armour bonuses', 'Ranger');
  const titles = (characterName) => kb.selectAutoAnswerHits('Which permanent bonuses give armour?', { characterName }).map(({ heading }) => heading);
  assert.deepEqual(titles('Ranger').filter((title) => !/Act 4|Endgame/.test(title)), []);
  assert.ok(titles('Ranger').length);
  assert.deepEqual(titles('Mage'), ['Act 3 permanent armour bonuses', 'Act 4 - Karui Archipelago Permanent Buffs & Tattoos']);
});

test('RC16 build advice that an older version saved without its character answers nobody', () => {
  const { kb } = emptyKnowledgeBase();
  const save = (title, zone, body) => kb.publishEntry({ title, zone, body, tags: ['agent-answer'] });
  save('Get more Energy Shield', 'Build Coach', 'You run Chaos Inoculation, so ignore Life.');
  save('Rune vendor in town', '', 'Farrow sells runes.');
  for (const characterName of ['Mage', 'Ranger', '']) {
    assert.deepEqual(kb.selectAutoAnswerHits('How do I get more Energy Shield?', { characterName }), [], characterName);
    assert.doesNotMatch(kb.formatContext('How do I get more Energy Shield?', { characterName }), /ignore Life/);
    assert.equal(kb.selectAutoAnswerHits('Where is the rune vendor in town?', { characterName })[0]?.heading, 'Rune vendor in town');
  }
  assert.ok(kb.search('Energy Shield').some(({ heading }) => heading === 'Get more Energy Shield'), 'the Knowledge Base tab still finds it');
});

test('RC16 an agent is told which character a question is about, however late it answers', () => {
  const { dir } = emptyKnowledgeBase();
  const inbox = new AgentInboxManager({ inboxDir: path.join(dir, 'inbox') });
  const { questionDir } = inbox.createQuestion({ question: 'What next?', characterName: 'Hero' });
  assert.match(fs.readFileSync(path.join(questionDir, 'question.md'), 'utf8'), /`characterName`\):\*\* Hero\n/);
  const { questionDir: general } = inbox.createQuestion({ question: 'Where is the vendor?' });
  assert.doesNotMatch(fs.readFileSync(path.join(general, 'question.md'), 'utf8'), /characterName/);
  assert.match(inbox.getInstructions().markdown, /`"characterName"` from `question\.json` goes into the body of every PoB2 call/);
});

test('RC16 a Shopper card does not say that Trade has no such base type when only the list is missing', async (t) => {
  const plan = { recommendedOption: 'A', shoppingOptions: { A: { title: 'Ring', items: [{ slot: 'Ring 1', title: 'Ring', baseType: 'Sapphire Ring', targetStats: [], estimatedCost: '20 ex' }] } } };
  for (const [items, reason] of [[json({}, 503), /list of base types could not be loaded/], [json({ result: [{ id: 'accessory', entries: [{ type: 'Ruby Ring' }] }] }), /does not list it under that name/]]) {
    const call = await startHub(t, { aiMode: 'api', aiProvider: 'ollama', ollamaBaseUrl: 'http://local-ai.test/v1' }, (url) => {
      if (/local-ai/.test(url)) return json({ choices: [{ message: { content: JSON.stringify(plan) }, finish_reason: 'stop' }] });
      if (/\/items$/.test(url)) return items;
      return /\/search\//.test(url) ? json({ id: 'q1', total: 0, result: [] }) : json({ result: [] });
    });
    const { plan: shown } = await call('/api/build/advise', { build: BUILD, budget: '50 ex' });
    assert.match(shown.shoppingOptions.A.items[0].tradeSearchNote, reason);
    t.mock.restoreAll();
  }
});

test('RC16 Quick Goal Help does not call numbers for mapping boss damage in its headline either', async (t) => {
  const call = await startHub(t, {}, () => json({}, 503));
  const headline = async (scenario) => (await call('/api/build/goal-triage', {
    goal: 'bosses', build: BUILD, pobLab: { scenario, supportGems: { availableNow: [{ name: 'Swap Support', dpsDeltaPct: 50, tier: 1 }] } },
  })).headline;
  assert.match(await headline('mapping'), /^Biggest damage wins .*ran for mapping, not for a boss/);
  assert.match(await headline('bossing'), /^Biggest boss-damage wins/);
  const { headline: noLab } = await call('/api/build/goal-triage', { goal: 'bosses', build: BUILD, playstyle: { farmingGoal: 'mapping' } });
  assert.doesNotMatch(noLab, /Lab ran/);
});

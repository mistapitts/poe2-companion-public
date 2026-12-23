'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const isolated = require('./helpers/isolated-env');

const { AgentInboxManager } = require('../hub/agent-inbox');
const { applyCoreProfilePatch, applyMemoryOps, normalizeCharacterMemory } = require('../hub/coach-memory');
const { startMainApp } = require('./helpers/main-app');

test('RC16 an earlier inbox folder is not forgotten when the record of folders is held at a start', (t) => {
  const dir = fs.mkdtempSync(path.join(isolated.root, 'held-record-'));
  const current = { inboxDir: path.join(dir, 'current'), dataDir: dir };
  const first = new AgentInboxManager({ ...current, inboxDir: path.join(dir, 'old') });
  const { id, answerTargetJson } = first.createQuestion({ question: 'Which ring?' });
  first.configure({ inboxDir: current.inboxDir });

  const realRead = fs.readFileSync;
  const held = t.mock.method(fs, 'readFileSync', (target, ...rest) => {
    if (path.basename(String(target)) === 'agent-inbox-routes.json') throw Object.assign(new Error('in use'), { code: 'EBUSY' });
    return realRead(target, ...rest);
  });
  const second = new AgentInboxManager(current);
  second.configure({ apiBaseUrl: 'http://127.0.0.1:4829' });
  const { id: newer } = second.createQuestion({ question: 'Which belt?' });
  held.mock.restore();
  assert.deepEqual(second.listQuestions().map((q) => q.id).sort(), [id, newer].sort(), 'Known again in the same session');

  fs.writeFileSync(answerTargetJson, JSON.stringify({ answer: 'The ruby one.' }));
  assert.deepEqual(new AgentInboxManager(current).scanAnswersFolder().map((record) => record.answer), ['The ruby one.']);
});

test('RC16 an agent with questions about two characters has to say on whose tree it looks for a passive', async (t) => {
  const build = (characterName) => JSON.stringify({ characterName, rawXml: '<PathOfBuilding2><Build level="20"/></PathOfBuilding2>', level: 20 });
  const app = await startMainApp(t, {
    config: { autoCharacter: { name: 'Alt', level: 20 } },
    files: Object.fromEntries(['Hero', 'Mage', 'Alt'].map((name) => [`builds/${name}.json`, build(name)])),
  });
  app.pob.answer = async () => ({ ok: true, results: [{ name: 'Acrobatics', allocated: true, pathDist: 0 }] });
  const query = async (body) => (await fetch(`http://127.0.0.1:${app.hubServer.address().port}/api/agent/pob/query`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })).json();
  for (const characterName of ['Hero', 'Mage']) app.agentInbox.createQuestion({ feature: 'buildCoach', question: 'What next?', characterName });
  for (const queryType of ['nodes', 'passives', 'keystone']) {
    const { ok, error } = await query({ queryType, query: 'acrobatics' });
    assert.equal(ok, false, `${queryType}: "allocated" was about Alt, whom nobody had asked about`);
    assert.match(error, /Hero/);
  }
  assert.equal((await query({ queryType: 'nodes', query: 'acrobatics', characterName: 'Mage' })).characterName, 'Mage');
  assert.equal((await query({ queryType: 'gems', query: 'spark' })).ok, true);
});

test('RC16 a new plan that names no build does not end the decision for a build', () => {
  const start = applyMemoryOps(normalizeCharacterMemory({}, 'Hero'), [{ op: 'add', topic: 'archetype', statement: 'Stay an Invoker' }], { source: 'coach', now: '2026-01-01T00:00:00.000Z' });
  const isKept = (plannedGoal) => applyCoreProfilePatch(start, { plannedGoal }, { now: '2026-01-02T00:00:00.000Z' }).memory.decisions
    .some((decision) => decision.statement === 'Stay an Invoker' && decision.status === 'active');
  for (const goal of ['Play tier 15 maps', 'Play more endgame content', 'Buy a better main hand weapon', 'Farm expedition instead of delirium', 'Mainly farm breaches', 'Play with friends on the weekend', 'Play an Invoker in maps']) assert.equal(isKept(goal), true, goal);
  for (const goal of ['Play Titan slams', 'Switch to bow', 'Main a Deadeye', 'Reroll to LA Deadeye and farm maps', 'Going spear now', 'Play minions instead']) assert.equal(isKept(goal), false, goal);
});

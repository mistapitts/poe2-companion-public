'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/isolated-env');

const { startMainApp } = require('./helpers/main-app');
const { isValidCoachSimRequest } = require('../hub/ai');

const XML = '<PathOfBuilding2><Build level="80" className="Sorceress"/><Skills/></PathOfBuilding2>';

/** The running app with a saved build. PoB2 itself is replaced: `asked` holds what it would have been sent. */
async function startWithBuild(t) {
  const app = await startMainApp(t, {
    config: { autoCharacter: { name: 'Hero' } },
    files: { 'builds/Hero.json': { characterName: 'Hero', level: 80, saveRev: 1, parserVersion: 2, pobQuestBuffs: [], rawXml: XML, equipped: {}, skills: [] } },
  });
  const asked = [];
  app.pob.answer = async (payload) => { asked.push(payload); return { ok: true }; };
  // The way a local AI agent calls the app.
  const post = async (route, body) => {
    const res = await fetch(`http://127.0.0.1:${app.hubServer.address().port}/api/agent/pob/${route}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    return res.json();
  };
  return { app, asked, post };
}

test('RC14 P1 every lookup the hub approves reaches PoB2 under the name PoB2 knows', async (t) => {
  const { asked, post } = await startWithBuild(t);
  const lookups = { skills: 'skills', gems: 'gems', supports: 'gems', nodes: 'nodes', passives: 'nodes', notables: 'nodes', uniques: 'uniques', stats: 'stats' };
  for (const [queryType, expected] of Object.entries(lookups)) {
    assert.equal(isValidCoachSimRequest({ kind: 'query', queryType, query: 'cold' }), true);
    assert.equal((await post('query', { queryType, query: 'cold' })).ok, true);
    assert.deepEqual([asked.at(-1).cmd, asked.at(-1).queryType], ['QUERY_POB', expected], 'RC13 answered most of these with the build stats');
  }
  const before = asked.length;
  const unknown = await post('query', { queryType: 'monsters', query: 'cold' });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /skills, gems, nodes, uniques, stats/);
  assert.equal(asked.length, before);
  assert.equal((await post('query', {})).ok, true, 'No type still means the build stats');
  assert.equal(asked.at(-1).queryType, 'stats');
});

test('RC14 gem changes reach PoB2 complete or not at all', async (t) => {
  const { asked, post } = await startWithBuild(t);
  const done = await post('whatif', {
    gemChanges: [
      { action: 'swap', gemName: 'Rapid Casting II', replaceGemName: 'Rapid Casting I' },
      { add: 'Comet', skillGroupIndex: 2 },
      { action: 'set level', gemName: 'Spark', level: 20 },
      { action: 'toggle', skillGroupIndex: 3, enabled: false },
    ],
  });
  assert.equal(done.ok, true, done.error);
  assert.deepEqual(asked.at(-1).gemChanges, [
    { action: 'swap', gemName: 'Rapid Casting II', replaceGemName: 'Rapid Casting I' },
    { action: 'add', skillGroupIndex: 2, gemName: 'Comet' },
    { action: 'setLevel', gemName: 'Spark', level: 20 },
    { action: 'toggle', skillGroupIndex: 3, enabled: false },
  ]);

  const before = asked.length;
  for (const bad of [{ action: 'swap', gemName: 'Comet' }, { action: 'explode', gemName: 'Comet' }, { action: 'toggle' }, 'Comet']) {
    const res = await post('whatif', { gemChanges: [{ action: 'add', gemName: 'Spark' }, bad] });
    assert.equal(res.ok, false);
    assert.match(res.error, /^Gem change 2 is not valid/, 'RC13 calculated the rest and called it the answer');
  }
  const tooMany = await post('whatif', { gemChanges: Array.from({ length: 9 }, () => ({ action: 'add', gemName: 'Spark' })) });
  assert.deepEqual([tooMany.ok, tooMany.error], [false, 'One calculation takes at most 8 gem changes.']);
  assert.equal(asked.length, before);

  assert.equal((await post('whatif', { addNodeNames: ['Heart of Ice'] })).ok, true);
  assert.equal(asked.at(-1).gemChanges, undefined);
});

test('RC14 the Build Coach window uses the same rules when it runs a calculation', async (t) => {
  const { app, asked } = await startWithBuild(t);
  assert.equal((await app.invoke('pob:engine-query', { rawXml: XML, queryType: 'supports', query: 'cold' })).ok, true);
  assert.equal(asked.at(-1).queryType, 'gems');
  const bad = await app.invoke('pob:engine-simulate-whatif', { rawXml: XML, gemChanges: [{ action: 'swap', gemName: 'Comet' }] });
  assert.equal(bad.ok, false);
});

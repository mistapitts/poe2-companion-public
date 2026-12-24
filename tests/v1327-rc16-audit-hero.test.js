'use strict';

// Journeys of one character through the whole app: its log, its progress, its builds and its questions.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const isolated = require('./helpers/isolated-env');

const { scanClientLogForVerisium } = require('../overlay/verisium-tracker');
const { startMainApp } = require('./helpers/main-app');
const { enter, levelUp, logLine, logText, login, openPage, savedBuild } = require('./helpers/renderer-page');

const at = (time, message) => `2026/12/${time} 123456 cffb0734 [INFO Client 4242] ${message}`;
const loginAt = (time) => at(time, 'Async connecting to lon01.login.pathofexile2.com:21269');

/** What "Auto-Detect from PoE2 Log" finds for this character. */
async function scanLog(t, lines, characterName) {
  const dir = fs.mkdtempSync(path.join(isolated.root, 'scan-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'Client.txt');
  fs.writeFileSync(file, `${lines.join('\r\n')}\r\n`);
  const { detected, visitedZones, summary } = await scanClientLogForVerisium(file, { characterName });
  return { found: Object.keys(detected).filter((id) => detected[id].status === 'auto'), visitedZones, autoCount: summary.autoCount };
}

test('RC16 the scan of the game log does not give a new character the runestones of an earlier one of that name', async (t) => {
  const farrow = (time) => at(time, 'Farrow: Another runestone! Well spotted.');
  const old = [
    loginAt('01 10:00:00'), at('01 10:01:00', '[SCENE] Set Source [The Grim Tangle]'), farrow('01 10:02:00'), at('01 10:03:00', ': Hero (Sorceress) is now level 12'),
    loginAt('02 10:00:00'), at('02 10:01:00', '[SCENE] Set Source [Hunting Grounds]'), farrow('02 10:02:00'), at('02 10:03:00', ': Hero (Sorceress) is now level 13'),
  ];
  assert.deepEqual((await scanLog(t, old, 'Hero')).found, ['v_a1_grim_tangle', 'v_a1_hunting_grounds'], 'One character keeps what it found in all its logins');
  const remade = [...old, loginAt('03 10:00:00'), at('03 10:01:00', '[SCENE] Set Source [The Riverbank]'), at('03 10:03:00', ': Hero (Witch) is now level 2')];
  assert.deepEqual(await scanLog(t, remade, 'Hero'), { found: [], visitedZones: [], autoCount: 0 });
  const goesOn = [...remade, loginAt('04 10:00:00'), at('04 10:01:00', '[SCENE] Set Source [Hunting Grounds]'), farrow('04 10:02:00'), at('04 10:03:00', ': Hero (Witch) is now level 11')];
  assert.deepEqual((await scanLog(t, goesOn, 'Hero')).found, ['v_a1_hunting_grounds'], 'What it finds itself counts');
});

test('RC16 the Zone Guide stays when a friend who was taken for the player leaves the area', async (t) => {
  const page = await openPage(t, { clientLog: logText(login(), enter('Clearfell'), levelUp('Hero', 12)) });
  await page.app.gameLogs(login(), enter('The Grelwood'), levelUp('Friend', 30));
  await page.idle();
  await page.app.gameLogs(logLine(': Friend has left the area.'));
  await page.idle();
  assert.equal(page.text('zone-widget-name'), 'The Grelwood', 'The guide was gone until the next zone');
  assert.equal(page.app.readConfig().characterProgress.friend?.visitedZones.length || 0, 0);
  assert.deepEqual(page.app.readConfig().characterProgress.hero.visitedZones, ['Clearfell'], 'Nobody is credited while the log does not say who plays');
});

test('RC16 an agent that is told to send characterName gets that character', async (t) => {
  const app = await startMainApp(t, { files: Object.fromEntries(['Hero', 'Mage'].map((name) => [`builds/${name}.json`, savedBuild(name)])) });
  const ask = async (query) => (await fetch(`http://127.0.0.1:${app.hubServer.address().port}/api/agent/character${query}`)).json();
  for (const characterName of ['Hero', 'Mage']) app.agentInbox.createQuestion({ feature: 'buildCoach', question: 'What next?', characterName });
  assert.match((await ask('')).error, /Send characterName with one of: .*Mage/);
  assert.equal((await ask('?characterName=Mage')).build?.characterName, 'Mage', 'The same message came back');
  assert.equal((await ask('?name=Hero')).build?.characterName, 'Hero');
});

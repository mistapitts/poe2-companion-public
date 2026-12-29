'use strict';

// The overlay page: the real index.html, preload.js and renderer scripts against the real main process and hub.
// helpers/renderer-page.js describes the page model.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const isolated = require('./helpers/isolated-env');

const {
  POB_READY, WITH_AI, enter, httpStatus, levelUp, logLine, logText, login, openHero, openPage, pobCode, pobXml, savedBuild,
} = require('./helpers/renderer-page');

// ------------------------------------------------------------------------------------------------------------
// Build Coach calculations
// ------------------------------------------------------------------------------------------------------------
const eCoachSims = [
  { kind: 'query', queryType: 'nodes', query: 'Eldritch', label: 'Passive lookup' },
  { kind: 'query', queryType: 'uniques', query: 'Choir', label: 'Unique lookup' },
  { kind: 'query', queryType: 'keystones', query: 'Chaos Inoculation', label: 'Keystone lookup' },
  { kind: 'whatif', gemChanges: [{ action: 'toggle', skillGroupIndex: 2, enabled: false }], label: 'Orb of Storms off' },
  { kind: 'whatif', gemChanges: [{ add: 'Arc', remove: 'Spark' }], label: 'Arc instead of Spark' },
];

test('RC14 P1 every lookup and gem change the Build Coach may ask for reaches Path of Building 2', async (t) => {
  const page = await openHero(t, {
    subTab: 'coach',
    settings: WITH_AI,
    ai: [{ answer: '', simRequests: eCoachSims }, { answer: 'Eldritch Battery is a keystone.' }],
  });
  const commands = [];
  page.app.pob.answer = (command) => { commands.push(command); return { ok: true, queryType: command.queryType, results: [{ name: 'Eldritch Battery' }] }; };
  await page.type('build-ask-input', 'Which passive should I take next?');
  await page.click('build-ask-send-btn');

  assert.deepEqual(commands.map(({ cmd, queryType, query, gemChanges }) => (cmd === 'QUERY_POB' ? [cmd, queryType, query] : [cmd, gemChanges])), [
    ['QUERY_POB', 'nodes', 'Eldritch'],
    ['QUERY_POB', 'uniques', 'Choir'],
    ['QUERY_POB', 'nodes', 'Chaos Inoculation'],
    ['SIMULATE_WHATIF', [{ action: 'toggle', skillGroupIndex: 2, enabled: false }]],
    ['SIMULATE_WHATIF', [{ action: 'swap', gemName: 'Arc', replaceGemName: 'Spark' }]],
  ]);
  assert.equal(page.prompts.length, 2);
  assert.match(page.prompts[1], /Eldritch Battery/, 'The AI answers from what PoB2 found');
  assert.match(page.text('build-coach-thread'), /Eldritch Battery is a keystone\..*✓ Verified in local PoB2 \(5\/5 calculations\)/);
  assert.equal(page.el('build-ask-input').value, '');
});

test('RC14 P1 when all of its calculations fail the Build Coach says so instead of showing an empty answer', async (t) => {
  const page = await openHero(t, { subTab: 'coach', settings: WITH_AI, ai: [{ answer: '', simRequests: eCoachSims.slice(0, 2) }] });
  page.app.pob.answer = ({ queryType }) => ({ ok: false, error: `${queryType} data is missing` });
  const failure = 'Build Coach could not answer: its local Path of Building 2 checks failed (Passive lookup: nodes data is missing; Unique lookup: uniques data is missing). Your question was kept so you can try again.';

  await page.type('build-ask-input', 'Which passive should I take next?');
  await page.click('build-ask-send-btn');
  assert.equal(page.text('build-coach-live-trace'), `⚠ ${failure}`);
  assert.deepEqual(page.toasts, [['Build Coach Could Not Answer', failure]]);
  assert.equal(page.el('build-ask-input').value, 'Which passive should I take next?');
  assert.equal(page.all('#build-coach-thread .coach-msg').length, 0, 'No empty bubble');
  assert.equal(page.prompts.length, 1, 'The player pays for one question only');

  // The same Build Coach answers inside Ask AI.
  await page.click('.tab-btn[data-tab="ask"]');
  await page.type('ask-input', 'What should I upgrade next?');
  await page.click('ask-send-btn');
  assert.equal(page.text('ask-status'), failure);
  assert.equal(page.el('ask-input').value, 'What should I upgrade next?');
  assert.doesNotMatch(page.text('ask-chat-thread'), /What should I upgrade next/);
  assert.deepEqual(page.app.pobBridge.loadCharacterMemory('Hero').chatMessages, []);
});

test('RC14 an answer whose calculations failed is marked as not verified, in both chats', async (t) => {
  const page = await openHero(t, { subTab: 'coach', settings: WITH_AI, ai: [{ answer: 'Take Eldritch Battery.', simRequests: eCoachSims.slice(0, 1) }] });
  page.app.pob.answer = () => ({ ok: false, error: 'PoB2 stopped' });
  const expected = /Not verified in Path of Building 2: Passive lookup: PoB2 stopped.*Take Eldritch Battery\..*⚠ Local PoB2 checks failed \(0\/1 calculation\)/;
  await page.type('build-ask-input', 'Which passive should I take next?');
  await page.click('build-ask-send-btn');
  assert.match(page.text('build-coach-thread'), expected);
  await page.click('.tab-btn[data-tab="ask"]');
  await page.type('ask-input', 'What should I upgrade next?');
  await page.click('ask-send-btn');
  assert.match(page.text('ask-chat-thread'), expected);
});

test('RC14 a calculation the app cannot run is reported, not ignored', async (t) => {
  const page = await openHero(t, {
    subTab: 'coach',
    answers: { 'POST /api/build/chat': { ok: true, edition: 'public', answer: '', simRequests: [{ kind: 'query', queryType: 'weather' }], simFollowupToken: 'x' } },
  });
  await page.type('build-ask-input', 'Which passive should I take next?');
  await page.click('build-ask-send-btn');
  assert.match(page.text('build-coach-live-trace'), /checks failed \(weather: Not calculated: the request was incomplete\.\)\. Your question was kept/);
});

// ------------------------------------------------------------------------------------------------------------
// Agent Inbox and AI settings
// ------------------------------------------------------------------------------------------------------------
const E_NAS = '\\\\nas\\games\\inbox';
const eWindowsOnly = process.platform === 'win32' ? false : 'Windows paths';
const eFolder = () => fs.mkdtempSync(path.join(isolated.root, 'lane-e-'));
const eHubSettings = async (page) => (await page.evaluate("localFetch('/api/settings')")).settings;

test('RC14 P1 a forgotten per-feature folder does not stop the player from saving a single Agent Inbox', { skip: eWindowsOnly }, async (t) => {
  const dir = eFolder();
  const page = await openPage(t, {
    files: { 'data/settings.json': { aiMode: 'agent-inbox', agentInboxDir: path.join(dir, 'old'), agentSingleInbox: true, agentFeatureInboxes: { askAi: E_NAS } } },
  });
  await page.receive('overlay:open-drawer', { tab: 'aiSetup' });
  assert.equal(page.visible('agent-feat-askAi'), false, 'The player cannot see the folder that is wrong');
  await page.type('agent-inbox-dir', path.join(dir, 'new'));
  await page.type('agent-answers-dir', path.join(dir, 'new', 'replies'));
  await page.click('agent-save-paths-btn');

  assert.equal(page.text('agent-status-line'), `✓ Saved! Watching ${path.join(dir, 'new', 'replies')}`);
  assert.equal((await eHubSettings(page)).agentInboxDir, path.join(dir, 'new'));
  assert.equal('agentFeatureInboxes' in page.sent('POST /api/agent/config')[0], false);
});

test('RC14 a folder the app cannot use is named, nothing is saved, and the player can correct it', { skip: eWindowsOnly }, async (t) => {
  const dir = eFolder();
  const page = await openPage(t, { settings: { aiMode: 'agent-inbox', agentInboxDir: path.join(dir, 'main') } });
  await page.receive('overlay:open-drawer', { tab: 'aiSetup' });
  await page.click('agent-single-inbox-chk');
  await page.type('agent-feat-buildCoach', E_NAS);
  await page.type('agent-inbox-dir', path.join(dir, 'other'));
  await page.click('agent-save-paths-btn');
  const kept = await eHubSettings(page);
  assert.deepEqual([kept.agentInboxDir, kept.agentSingleInbox], [path.join(dir, 'main'), true]);
  assert.equal(page.el('agent-feat-buildCoach').value, E_NAS);
  assert.match(page.text('agent-status-line'), /^Not saved\. .*\\\\nas\\games\\inbox/);

  await page.type('agent-feat-buildCoach', path.join(dir, 'coach'));
  await page.click('agent-save-paths-btn');
  assert.match(page.text('agent-status-line'), /^✓ Saved!/);
  const saved = await eHubSettings(page);
  assert.deepEqual([saved.agentInboxDir, saved.agentSingleInbox, saved.agentFeatureInboxes.buildCoach], [path.join(dir, 'other'), false, path.join(dir, 'coach')]);
});

test('RC14 P1 the player is told at startup, once, that an Agent Inbox folder cannot be used', { skip: eWindowsOnly }, async (t) => {
  const settings = { aiMode: 'agent-inbox', agentInboxDir: E_NAS, agentSingleInbox: false, agentFeatureInboxes: { buildCoach: E_NAS } };
  const page = await openPage(t, { files: { 'data/settings.json': settings } });
  assert.deepEqual(page.toasts.map(([title]) => title), ['Agent Inbox Problem']);
  assert.match(page.toasts[0][1], /\\\\nas\\games\\inbox.*Open AI Setup to see the other problems\.$/);
  await page.receive('overlay:open-drawer', { tab: 'aiSetup' });
  assert.match(page.text('agent-inbox-warnings'), /questions go to.*Build Coach questions are paused/);
  assert.equal(page.toasts.length, 1);

  const dir = eFolder();
  await page.type('agent-inbox-dir', dir);
  await page.type('agent-feat-buildCoach', '');
  await page.click('agent-save-paths-btn');
  assert.equal(page.visible('agent-inbox-warnings'), false, page.text('agent-status-line'));

  const direct = await openPage(t, { files: { 'data/settings.json': { ...settings, aiMode: 'api' } } });
  assert.deepEqual(direct.toasts, [], 'With an API key no question goes to a folder');
});

test('RC14 P1 an AI mode or setting that could not be saved goes back to what is really in use', async (t) => {
  const page = await openHero(t, { settings: { aiMode: 'agent-inbox', goalTriageMode: 'math', checkLocalKbFirst: true } });
  page.answer('POST /api/settings', httpStatus(500, { ok: false, error: 'The settings file could not be written.' }));
  await page.choose('build-goal-mode-select', 'api');
  assert.equal(page.el('build-goal-mode-select').value, 'math');

  await page.click('.tab-btn[data-tab="aiSetup"]');
  await page.click('ai-check-kb-first');
  assert.equal(page.el('ai-check-kb-first').checked, true);
  await page.click('ai-mode-api');
  assert.deepEqual([page.el('ai-mode-agent').checked, page.el('ai-mode-api').checked], [true, false]);
  assert.deepEqual([page.visible('ai-agent-panel'), page.visible('ai-direct-panel')], [true, false]);
  assert.match(page.text('active-provider-pill'), /Local Agent Inbox/);

  const reason = 'The settings file could not be written.';
  assert.deepEqual(page.toasts, [['Quick Goal Help Mode Not Changed', reason], ['Setting Not Saved', reason], ['AI Mode Not Changed', reason]]);
});

test('RC14 the tutorial shows the AI mode that is really in use when a change could not be saved', async (t) => {
  const page = await openPage(t, { settings: { aiMode: 'agent-inbox' } });
  page.answer('POST /api/settings', httpStatus(500, { ok: false, error: 'The settings file could not be written.' }));
  await page.receive('overlay:open-tutorial');
  await page.click('tut-ai-mode-api');
  assert.deepEqual([page.el('tut-ai-mode-agent').checked, page.el('tut-ai-mode-api').checked], [true, false]);
  assert.deepEqual(page.toasts, [['AI Mode Not Changed', 'The settings file could not be written.']]);
});

test('RC14 P2 a question whose Agent Inbox folder is gone goes back to the player and to no other agent', async (t) => {
  const dir = eFolder();
  const main = path.join(dir, 'main');
  const drive = path.join(dir, 'usb');
  const page = await openHero(t, {
    subTab: 'coach',
    settings: { aiMode: 'agent-inbox', checkLocalKbFirst: false, agentInboxDir: main, agentSingleInbox: false, agentFeatureInboxes: { askAi: path.join(drive, 'ask'), buildCoach: path.join(drive, 'coach') } },
  });
  // The drive is unplugged: a file is in the way, so the folder cannot be made again either.
  fs.rmSync(drive, { recursive: true });
  fs.writeFileSync(drive, '');

  const sentToMain = () => fs.readdirSync(path.join(main, 'questions'));

  await page.type('build-ask-input', 'Which support gem next?');
  await page.click('build-ask-send-btn');
  assert.deepEqual(sentToMain(), []);
  assert.equal(page.el('build-ask-input').value, 'Which support gem next?');
  assert.equal(page.all('#build-coach-thread .coach-msg').length, 0);
  assert.match(page.text('build-coach-live-trace'), /was not sent\..*usb/);

  await page.click('.tab-btn[data-tab="ask"]');
  await page.type('ask-input', 'Who drops Headhunter?');
  await page.click('ask-send-btn');
  assert.deepEqual(sentToMain(), []);
  assert.equal(page.el('ask-input').value, 'Who drops Headhunter?');
  assert.equal(page.text('ask-chat-thread'), '');
  assert.match(page.text('ask-status'), /was not sent\..*usb/);
  assert.equal(page.toasts.at(-1)[0], 'Question Not Sent');

  fs.unlinkSync(drive);
  await page.click('ask-send-btn');
  assert.equal(page.el('ask-input').value, '', 'The kept question can simply be sent again');
  assert.equal(fs.readdirSync(path.join(drive, 'ask', 'questions')).length, 1);
});

// ------------------------------------------------------------------------------------------------------------
// Whose build is it
// ------------------------------------------------------------------------------------------------------------
/** Every saved build with the helmet in it, as the app would load it: { Hero: 'Old Crown' }. */
const eSavedHelmets = (page) => Object.fromEntries(page.app.pobBridge.listSavedBuilds()
  .map(({ characterName }) => [characterName, page.app.pobBridge.loadSavedBuild(characterName).equipped.Helmet.name]).sort());
const eShownCharacter = (page) => page.text('build-char-summary').split(' ')[0];
async function ePaste(page, options) {
  if (!page.visible('build-paste-box')) await page.click('build-paste-toggle-btn');
  await page.type('build-paste-input', pobCode(options));
  await page.click('build-paste-import-btn');
}
/** The player copies a build in Path of Building 2 while the app's import guide is open. */
async function eImportFromPob(page, options, activeName) {
  const { pobBridge } = page.app;
  await pobBridge.startGuideSession(activeName);
  assert.equal(await pobBridge._handleCapturedXml(pobXml(options)), true);
  pobBridge.stopGuideSession();
  await page.idle();
}
/** The same player closes the app and starts it again: same files, same browser storage. */
async function eRestart(t, page) {
  const { userData, hubServer } = page.app;
  const { clientLogPath, pobCustomDir, ...config } = page.app.readConfig();
  page.close();
  hubServer.closeAllConnections();
  await new Promise((resolve) => { hubServer.close(resolve); });
  const files = {};
  for (const name of fs.readdirSync(userData, { recursive: true })) {
    const file = path.join(userData, name);
    if (/^(?:builds|data)/.test(name) && fs.statSync(file).isFile()) files[name] = fs.readFileSync(file);
  }
  return openHero(t, { config, files, clientLog: fs.readFileSync(clientLogPath, 'utf8'), storage: page.storage, builds: [] });
}
const eAsAlt = [login(), enter('Clearfell Encampment'), levelUp('Alt', 11)];

test('RC14 P2 a pasted code for another character is saved nowhere until the player says where it goes', async (t) => {
  const page = await openHero(t, { builds: [savedBuild('Mage', { helmet: 'Mage Crown' }), savedBuild('Hero')] });
  const untouched = { Hero: 'Old Crown', Mage: 'Mage Crown' };
  await ePaste(page, { name: 'Mage', level: 91, helmet: 'New Crown' });
  assert.match(page.text('build-paste-identity'), /Mage/);
  assert.deepEqual(eSavedHelmets(page), untouched);
  await page.click('build-paste-identity-cancel-btn');
  assert.equal(page.visible('build-paste-identity'), false);
  assert.deepEqual(eSavedHelmets(page), untouched);

  await page.click('build-paste-import-btn');
  await page.click('build-paste-as-import-btn');
  assert.deepEqual(eSavedHelmets(page), { Hero: 'Old Crown', Mage: 'New Crown' });
  assert.equal(eShownCharacter(page), 'Hero', 'The character being played stays open');

  await ePaste(page, { name: 'Mage', level: 91, helmet: 'Newest Crown' });
  await page.click('build-paste-as-active-btn');
  assert.deepEqual(eSavedHelmets(page), { Hero: 'Newest Crown', Mage: 'New Crown' });
  assert.match(page.text('build-char-summary'), /^Hero .*Lvl 91/);
});

test('RC14 P2 a pasted code of a character this PC does not know never replaces a saved build by itself', async (t) => {
  const page = await openHero(t);
  await ePaste(page, { name: 'Stranger', helmet: 'New Crown' });
  assert.equal(page.visible('build-paste-identity'), true);
  assert.deepEqual(eSavedHelmets(page), { Hero: 'Old Crown' });
  await page.click('build-paste-as-import-btn');
  const { Hero, ...others } = eSavedHelmets(page);
  assert.deepEqual([Hero, Object.values(others)], ['Old Crown', ['New Crown']]);
  assert.equal(eShownCharacter(page), 'Hero');

  await page.app.gameLogs(login(), enter('Clearfell Encampment'), levelUp('Stranger', 81));
  await page.idle();
  assert.equal(eShownCharacter(page), 'Stranger', 'Now the game log has told the app who that was');
  assert.deepEqual(eSavedHelmets(page), { Hero: 'Old Crown', Stranger: 'New Crown' });
});

test('RC14 P2 a code that is or can be of the active character is imported without a question', async (t) => {
  const page = await openHero(t);
  for (const code of [{ helmet: 'New Crown' }, { name: 'Hero', helmet: 'Newest Crown' }]) {
    await ePaste(page, code);
    assert.equal(page.visible('build-paste-identity'), false);
    assert.deepEqual(eSavedHelmets(page), { Hero: code.helmet });
  }
  await ePaste(page, { level: 7, helmet: 'Beginner Crown' });
  assert.equal(page.visible('build-paste-identity'), true, 'Hero has been level 80 already');
  assert.deepEqual(eSavedHelmets(page), { Hero: 'Newest Crown' });
});

test('RC14 P2 the question about a pasted code ends when the code or the character changes', async (t) => {
  const page = await openHero(t);
  await ePaste(page, { name: 'Mage' });
  assert.equal(page.visible('build-paste-identity'), true);
  await page.type('build-paste-input', pobCode({ helmet: 'New Crown' }));
  assert.equal(page.visible('build-paste-identity'), false, 'It was about the other code');

  // The answer may also come after the player has already pasted something else.
  const parsing = page.hold('pob:parse-code');
  await ePaste(page, { name: 'Mage' });
  await page.type('build-paste-input', pobCode({ helmet: 'New Crown' }));
  await parsing[0].go();
  parsing.stop();
  assert.equal(page.visible('build-paste-identity'), false);
  assert.match(page.text('build-pob-progress'), /nothing was imported/);

  await ePaste(page, { name: 'Mage' });
  assert.equal(page.visible('build-paste-identity'), true);
  await page.app.gameLogs(...eAsAlt);
  await page.idle();
  assert.equal(page.el('build-paste-identity').classList.contains('hidden'), true, 'Hero is not the active character any more');
  assert.deepEqual(eSavedHelmets(page), { Hero: 'Old Crown' });
});

test('RC14 P2 a pasted code never ends up on a character that logged in while it was being read', async (t) => {
  const page = await openHero(t, { builds: [savedBuild('Hero'), savedBuild('Alt', { helmet: 'Alt Crown' })] });
  const parsing = page.hold('pob:parse-code');
  await ePaste(page, { helmet: 'New Crown' });
  await page.app.gameLogs(...eAsAlt);
  await page.idle();
  await parsing[0].go();
  parsing.stop();
  assert.equal(eShownCharacter(page), 'Alt');
  assert.deepEqual(eSavedHelmets(page), { Alt: 'Alt Crown', Hero: 'Old Crown' });
  assert.match(page.text('build-pob-progress'), /changed while/);

  const saving = page.hold('pob:save-build');
  await page.click('build-paste-import-btn');
  await page.app.gameLogs(login(), enter('Clearfell Encampment'), levelUp('Hero', 81));
  await page.idle();
  await saving[0].go();
  saving.stop();
  assert.equal(eShownCharacter(page), 'Hero');
  assert.deepEqual(eSavedHelmets(page), { Alt: 'New Crown', Hero: 'Old Crown' });
  assert.equal(page.text('build-pob-progress'), 'Saved the code as Alt. Your active character changed meanwhile, so it was not opened.');
});

test('RC14 P2 after a new login everything stays, but nobody is credited until the game log names a character', async (t) => {
  const plan = { summary: 'Life first', shoppingOptions: { A: { title: 'Life helmet', items: [] } }, recommendedOption: 'A' };
  const page = await openHero(t, { subTab: 'shopper', answers: { 'POST /api/build/advise': { ok: true, plan } } });
  await page.click('build-generate-btn');
  await page.idle();
  const visited = () => page.app.readConfig().characterProgress.hero.visitedZones;
  const shown = () => [eShownCharacter(page), page.text('build-recs-main').includes('Life helmet'), page.text('zone-widget-name')];
  assert.deepEqual(shown(), ['Hero', true, 'Clearfell Encampment']);
  assert.deepEqual(visited(), ['Clearfell Encampment']);

  await page.app.gameLogs(login());
  await page.idle();
  assert.deepEqual(shown(), ['Hero', true, ''], 'Character select clears the zone and keeps the last character and plan');
  await page.app.gameLogs(enter('The Grelwood'));
  await page.idle();
  assert.deepEqual(shown(), ['Hero', true, 'The Grelwood'], 'The guide follows whoever is playing');
  assert.deepEqual(visited(), ['Clearfell Encampment'], 'It may be another character');
  await page.click('.tab-btn[data-tab="ask"]');
  assert.equal(page.text('ask-char-banner'), 'Character: Hero · Lv 80 Sorceress · Act 1 (last seen, not confirmed since the last login)');

  await page.app.gameLogs(levelUp('Hero', 81));
  await page.idle();
  assert.deepEqual(visited(), ['Clearfell Encampment', 'The Grelwood'], 'The zone Hero is standing in is not lost');
  assert.equal(page.text('ask-char-banner'), 'Auto-Tracked Character: Hero · Lv 81 Sorceress · Act 1');
});

test('RC14 P2 rewards and Verisium finds are not credited to a character that is not confirmed', async (t) => {
  const page = await openHero(t);
  const reward = { kind: 'reward', rewardId: 'a1_beira', label: 'Beira', zone: 'Freythorn' };
  const vault = { id: 'v_a1_grim_tangle', status: 'auto', zone: 'Grim Tangle' };
  const credited = () => {
    const { characterProgress, verisiumProgressByScope } = page.app.readConfig();
    return [characterProgress.hero.checkedRewards, Object.entries(verisiumProgressByScope).map(([scope, finds]) => [scope, Object.keys(finds)])];
  };
  await page.app.gameLogs(login(), enter('The Grelwood'));
  await page.idle();
  await page.receive('overlay:quest-progress', reward);
  await page.receive('overlay:verisium-event', vault);
  assert.deepEqual(credited(), [[], []]);
  await page.app.gameLogs(levelUp('Hero', 81));
  await page.idle();
  await page.receive('overlay:quest-progress', reward);
  await page.receive('overlay:verisium-event', vault);
  assert.deepEqual(credited(), [['a1_beira'], [['conquerors_of_wraeclast|hero', ['v_a1_grim_tangle']]]]);
});

test('RC14 P2 characters whose names differ only in letters outside a-z have Verisium finds of their own', async (t) => {
  // Older versions filed both of them under "zo_". Neither may lose what is stored there.
  const before = { v_a1_grim_tangle: { status: 'manual', source: 'user' } };
  const page = await openHero(t, { config: { verisiumProgressByScope: { 'conquerors_of_wraeclast|zo_': before } } });
  const finds = () => Object.fromEntries(Object.entries(page.app.readConfig().verisiumProgressByScope).map(([scope, found]) => [scope.split('|')[1], Object.keys(found)]));
  const play = async (name) => { await page.app.gameLogs(login(), enter('The Grelwood'), levelUp(name, 9)); await page.idle(); };
  await play('Zoë');
  await page.receive('overlay:verisium-event', { id: 'v_a2_keth', status: 'auto', zone: 'Keth' });
  await play('Zoé');
  await page.app.invoke('verisium:toggle', { scopeKey: page.evaluate('getActiveVerisiumScopeKey()'), entryId: 'v_a3_azak_bog', checked: true });
  assert.deepEqual(finds(), { zo_: ['v_a1_grim_tangle'], zoë: ['v_a1_grim_tangle', 'v_a2_keth'], zoé: ['v_a1_grim_tangle', 'v_a3_azak_bog'] });
  await play('Ярослав');
  assert.equal(page.evaluate('Object.keys(getVerisiumProgress()).length'), 0);
});

test('RC14 P2 with another game log nobody\'s saved build opens by itself, but the player can open it', async (t) => {
  const page = await openHero(t);
  const otherLog = path.join(page.app.dir, 'Other.txt');
  fs.writeFileSync(otherLog, logText(login(), enter('Clearfell Encampment')));
  await page.click('.tab-btn[data-tab="settings"]');
  await page.type('set-client-log', otherLog);
  await page.click('save-client-settings-btn');
  await page.app.waitFor(() => page.app.sentTo('overlay:character-updated').at(-1) === null, 'the character of the old log to be dropped');
  await page.idle();
  await page.click('.tab-btn[data-tab="build"]');
  assert.equal(page.visible('build-main-content'), false);
  assert.equal(page.visible('build-empty-state'), true);
  await page.receive('overlay:open-drawer', { tab: 'build' });
  assert.equal(page.visible('build-main-content'), false, 'Opening the tab again changes nothing');

  await page.click('build-open-saved-btn');
  assert.equal(eShownCharacter(page), 'Hero');
  await page.click('.tab-btn[data-tab="ask"]');
  await page.click('.tab-btn[data-tab="build"]');
  assert.equal(eShownCharacter(page), 'Hero', 'What the player opened stays open');

  // The next start still knows that this log belongs to somebody else.
  const again = await eRestart(t, page);
  assert.equal(again.visible('build-main-content'), false);
});

test('RC14 an offline player whose log never named a character gets the newest saved build', async (t) => {
  const page = await openPage(t, { builds: [savedBuild('Hero')], answers: POB_READY, config: { pobLabAutoMode: 'manual' } });
  await page.receive('overlay:open-drawer', { tab: 'build' });
  assert.equal(eShownCharacter(page), 'Hero');
});

test('RC14 another confirmed character gets its own build, and one without a build gets none', async (t) => {
  const page = await openHero(t, { builds: [savedBuild('Hero'), savedBuild('Alt', { helmet: 'Alt Crown' })] });
  await page.app.gameLogs(...eAsAlt);
  await page.idle();
  assert.equal(eShownCharacter(page), 'Alt');
  await page.app.gameLogs(login(), enter('Clearfell Encampment'), levelUp('Newcomer', 2));
  await page.idle();
  assert.equal(page.visible('build-main-content'), false, 'Nobody else\'s build is shown for the newcomer');
});

test('RC14 P2 an import never hands a character the target guide of the build on screen', async (t) => {
  const guide = (name) => ({ build: { targetBuildInput: `https://pobb.in/${name}`, targetBuildLabel: `${name} guide` } });
  const page = await openPage(t, { builds: [savedBuild('Mage', guide('mage')), savedBuild('Hero', guide('hero'))], answers: POB_READY, config: { pobLabAutoMode: 'manual' } });
  const guideOf = (name) => page.app.pobBridge.loadSavedBuild(name).targetBuildInput;
  await page.receive('overlay:open-drawer', { tab: 'build' });
  assert.equal(eShownCharacter(page), 'Hero');

  await ePaste(page, { name: 'Mage', helmet: 'New Crown' });
  assert.deepEqual([eShownCharacter(page), page.el('build-target-input').value, guideOf('Mage')], ['Mage', 'https://pobb.in/mage', 'https://pobb.in/mage']);
  await eImportFromPob(page, { name: 'Hero', helmet: 'Newest Crown' }, '');
  assert.deepEqual([eShownCharacter(page), page.el('build-target-input').value, guideOf('Hero')], ['Hero', 'https://pobb.in/hero', 'https://pobb.in/hero']);
  assert.deepEqual(eSavedHelmets(page), { Hero: 'Newest Crown', Mage: 'New Crown' });
});

test('RC14 P2 an import for another character is opened only when the active one is no longer confirmed', async (t) => {
  const page = await openHero(t, { builds: [savedBuild('Mage', { helmet: 'Mage Crown' }), savedBuild('Hero')] });
  await eImportFromPob(page, { name: 'Mage', helmet: 'New Crown' }, 'Hero');
  assert.equal(eShownCharacter(page), 'Hero');
  assert.deepEqual(page.toasts, [['Build Saved for Another Character', 'Saved Mage without replacing your active character (Hero).']]);
  assert.deepEqual(eSavedHelmets(page), { Hero: 'Old Crown', Mage: 'New Crown' });

  await page.app.gameLogs(login());
  await page.idle();
  await eImportFromPob(page, { name: 'Mage', helmet: 'Newest Crown' }, 'Hero');
  assert.equal(eShownCharacter(page), 'Mage', 'The player is about to play somebody else');
  await page.app.gameLogs(enter('Clearfell Encampment'), levelUp('Hero', 81));
  await page.idle();
  assert.equal(eShownCharacter(page), 'Hero', 'The game log knows better');
});

test('RC14 a guided import that was opened before the game log named the character is filed under that name', async (t) => {
  const page = await openPage(t, { answers: POB_READY, config: { pobLabAutoMode: 'manual' }, clientLog: logText(login(), enter('Clearfell Encampment')) });
  const { pobBridge } = page.app;
  await pobBridge.startGuideSession('');
  await page.app.gameLogs(levelUp('Newbie', 12));
  await page.idle();
  assert.equal(await pobBridge._handleCapturedXml(pobXml({ name: 'Newbie', level: 12 })), true);
  pobBridge.stopGuideSession();
  await page.receive('overlay:open-drawer', { tab: 'build' });
  assert.equal(eShownCharacter(page), 'Newbie');
  assert.deepEqual(page.toasts.map(([title]) => title), ['Character Imported from PoB2!'], 'RC13 called it a build of another character');
});

test('RC14 P2 the next start opens the build of the last character, not the newest one, and says it is not confirmed', async (t) => {
  const page = await openPage(t, {
    config: { pobLabAutoMode: 'manual', autoCharacter: { name: 'Hero', level: 80, className: 'Sorceress' } },
    clientLog: logText(login(), enter('Clearfell Encampment')),
    builds: [savedBuild('Hero'), savedBuild('Mage')],
    answers: POB_READY,
  });
  await page.receive('overlay:open-drawer', { tab: 'build' });
  assert.equal(eShownCharacter(page), 'Hero');
  await page.click('.tab-btn[data-tab="ask"]');
  assert.match(page.text('ask-char-banner'), /^Character: Hero .*not confirmed since the last login/);
  assert.deepEqual(page.app.readConfig().characterProgress, {});
});

// ------------------------------------------------------------------------------------------------------------
// Upgrade Shopper and Quick Help answers belong to what was asked
// ------------------------------------------------------------------------------------------------------------
const eAdvice = (title, more = {}) => ({ ok: true, plan: { summary: title, shoppingOptions: { A: { title, items: [] } }, recommendedOption: 'A' }, ...more });
/** Instead of the guide site: a guide address ending in A is "Guide A". */
const E_GUIDES = { 'POST /api/build/target': ({ input }) => ({ ok: true, target: { label: `Guide ${input.at(-1)}` } }) };
const eGuideInfo = (letter) => ({ targetBuildInfo: { label: `Guide ${letter}` } });
const eGuideUrl = (letter) => `https://pobb.in/${letter}`;
async function eLinkGuide(page, letter) {
  await page.type('build-target-input', eGuideUrl(letter));
  await page.click('build-target-save-btn');
}
/** The guide on disk, in the box and in the "Following" line. */
const eGuideState = (page, name = 'Hero') => [page.app.pobBridge.loadSavedBuild(name).targetBuildInput || '', page.el('build-target-input').value, page.text('build-target-linked-pill')];
const eFollowing = (letter) => [eGuideUrl(letter), eGuideUrl(letter), `✓ Following: Guide ${letter}`];

test('RC14 P2 a late Shopper plan never brings back a target guide the player has replaced or removed', async (t) => {
  const page = await openHero(t, { subTab: 'shopper', answers: E_GUIDES });
  await eLinkGuide(page, 'A');
  const asking = page.hold('POST /api/build/advise');
  await page.click('build-generate-btn');
  assert.equal(asking[0].body.targetBuildInput, eGuideUrl('A'));
  await eLinkGuide(page, 'B');
  await asking[0].answer(eAdvice('Crown for guide A', eGuideInfo('A')));
  assert.deepEqual(eGuideState(page), eFollowing('B'));
  assert.match(page.text('build-recs-main'), /You changed your target guide after this plan was requested.*Crown for guide A/);

  await page.click('build-generate-btn');
  assert.equal(asking[1].body.targetBuildInput, eGuideUrl('B'));
  await page.click('build-target-clear-btn');
  await asking[1].answer(eAdvice('Crown for guide B', eGuideInfo('B')));
  assert.deepEqual(eGuideState(page), ['', '', '']);
  assert.match(page.text('build-recs-main'), /You changed your target guide after this plan was requested.*Crown for guide B/);

  // Asked again without a guide, the plan and the choice agree.
  asking.stop();
  page.answer('POST /api/build/advise', eAdvice('Crown for no guide'));
  await page.click('build-generate-btn');
  assert.match(page.text('build-recs-main'), /Crown for no guide/);
  assert.doesNotMatch(page.text('build-recs-main'), /You changed your target guide/);
});

test('RC14 P2 a plan links the guide it was made for, unless the player has typed another one', async (t) => {
  const page = await openHero(t, { subTab: 'shopper', answers: { 'POST /api/build/advise': eAdvice('Crown for guide A', eGuideInfo('A')) } });
  await page.type('build-target-input', eGuideUrl('A'));
  await page.click('build-generate-btn');
  assert.deepEqual(eGuideState(page), eFollowing('A'));

  await page.type('build-target-input', eGuideUrl('B'));
  const asking = page.hold('POST /api/build/advise');
  await page.click('build-generate-btn');
  assert.equal(asking[0].body.targetBuildInput, eGuideUrl('B'));
  await page.type('build-target-input', eGuideUrl('C'));
  await asking[0].answer(eAdvice('Crown for guide B', eGuideInfo('B')));
  assert.deepEqual(eGuideState(page), [eGuideUrl('A'), eGuideUrl('C'), '✓ Following: Guide A'], 'Guide C is not linked until the player says so');
});

test('RC14 only the newest choice of guide is linked, and only to the build it was made for', async (t) => {
  const page = await openHero(t, { subTab: 'shopper', answers: E_GUIDES, builds: [savedBuild('Alt', { helmet: 'Alt Crown' }), savedBuild('Hero')] });
  const reading = page.hold('POST /api/build/target');
  await eLinkGuide(page, 'A');
  await eLinkGuide(page, 'B');
  await reading[1].go();
  await reading[0].go();
  assert.deepEqual(eGuideState(page), eFollowing('B'), 'Guide A was slower but older');

  await eLinkGuide(page, 'C');
  await page.click('build-target-clear-btn');
  await reading[2].go();
  assert.deepEqual(eGuideState(page), ['', '', '']);

  await eLinkGuide(page, 'D');
  await page.app.gameLogs(...eAsAlt);
  await page.idle();
  await reading[3].go();
  assert.deepEqual([eGuideState(page, 'Alt'), eGuideState(page, 'Hero')[0]], [['', '', ''], '']);
  assert.deepEqual(page.toasts.at(-1), ['Target Guide Not Linked', 'Another build was opened while the guide was being read, so nothing was linked.']);
});

test('RC14 P2 linking a guide keeps a newer save of the same build', async (t) => {
  const page = await openHero(t, { answers: E_GUIDES });
  // Another part of the app saves new gear while the page still shows the older copy.
  page.app.pobBridge.saveBuild({ ...page.app.pobBridge.loadSavedBuild('Hero'), equipped: { Helmet: { name: 'New Crown', baseType: 'Iron Crown', mods: [] } } });
  await eLinkGuide(page, 'A');
  assert.deepEqual(eGuideState(page), eFollowing('A'));
  assert.deepEqual(eSavedHelmets(page), { Hero: 'New Crown' });

  page.answer('pob:save-build', { ok: false, error: 'The disk is full.' });
  await eLinkGuide(page, 'B');
  assert.equal(page.text('build-advisor-status'), 'Could not save target guide/PoB: The disk is full.');
  assert.equal(page.text('build-target-linked-pill'), '✓ Following: Guide A', 'Guide A is still the linked one');
});

test('RC14 P2 a plan made for older gear is marked as outdated and does not replace the newer build', async (t) => {
  const page = await openHero(t, { subTab: 'shopper' });
  const asking = page.hold('POST /api/build/advise');
  await page.click('build-generate-btn');
  await page.click('build-quick-slot-toggle-btn');
  await page.choose('build-quick-slot-select', 'Helmet');
  await page.type('build-quick-slot-text', 'Rarity: RARE\nNew Crown\nIron Crown\n--------\n+90 to maximum Life');
  await page.click('build-quick-slot-apply-btn');
  assert.deepEqual(eSavedHelmets(page), { Hero: 'New Crown' });

  await asking[0].answer(eAdvice('Another helmet', { analysis: { headline: 'about the old helmet' } }));
  assert.match(page.text('build-recs-main'), /You updated your gear or skills while this plan was being made.*Another helmet/);
  assert.deepEqual(eSavedHelmets(page), { Hero: 'New Crown' });
});

test('RC14 a quick update that reached the disk is not called cancelled when another build is open by then', async (t) => {
  const page = await openHero(t, { builds: [savedBuild('Alt', { helmet: 'Alt Crown' }), savedBuild('Hero')] });
  const saving = page.hold('pob:save-build');
  await page.click('build-quick-slot-toggle-btn');
  await page.choose('build-quick-slot-select', 'Helmet');
  await page.type('build-quick-slot-text', 'Rarity: RARE\nNew Crown\nIron Crown\n--------\n+90 to maximum Life');
  await page.click('build-quick-slot-apply-btn');
  await page.type('build-quick-skill-name', 'Arc');
  await page.click('build-quick-skill-apply-btn');
  assert.equal(saving.length, 2);
  await page.app.gameLogs(...eAsAlt);
  await page.idle();

  await saving[0].go();
  assert.deepEqual(page.toasts.at(-1), ['Quick Update Saved', 'Helmet was saved to the build of Hero.']);
  await saving[1].go();
  assert.deepEqual(page.toasts.at(-1), ['Quick Update Cancelled', 'Active build changed while saving — no other character was overwritten.'], 'This one was made for the build before the helmet');
  assert.deepEqual(eSavedHelmets(page), { Alt: 'Alt Crown', Hero: 'New Crown' });
});

test('RC14 a plan asked in another league says so', async (t) => {
  const page = await openHero(t, { subTab: 'shopper' });
  const asking = page.hold('POST /api/build/advise');
  await page.click('build-generate-btn');
  assert.equal(asking[0].body.league, 'Conquerors of Wraeclast');
  await page.click('.tab-btn[data-tab="settings"]');
  await page.type('set-poe2-league', 'Standard');
  await page.click('save-client-settings-btn');
  await asking[0].answer(eAdvice('Old league crown'));
  await page.click('.tab-btn[data-tab="build"]');
  assert.match(page.text('build-recs-main'), /Active league changed to Standard — results below were shopped for Conquerors of Wraeclast\..*Old league crown/);
});

test('RC14 P2 stopping the Shopper, another character and a new import all end the running search', async (t) => {
  const page = await openHero(t, { subTab: 'shopper', builds: [savedBuild('Alt', { helmet: 'Alt Crown' }), savedBuild('Hero')], answers: { 'POST /api/build/advise': eAdvice('First plan') } });
  await page.click('build-generate-btn');
  assert.equal(page.visible('build-cancel-plan-btn'), false);
  const asking = page.hold('POST /api/build/advise');

  await page.click('build-generate-btn');
  await page.click('build-cancel-plan-btn');
  assert.equal(asking[0].entry.aborted, true, 'The connection is closed, so the hub stops searching too');
  assert.equal(page.toasts.at(-1)[0], 'Upgrade Shopper cancelled.');
  assert.equal(page.el('build-generate-btn').disabled, false);

  await page.click('build-generate-btn');
  await ePaste(page, { helmet: 'New Crown' });
  assert.equal(asking[1].entry.aborted, true);

  await page.click('build-generate-btn');
  await page.app.gameLogs(...eAsAlt);
  await page.idle();
  assert.equal(asking[2].entry.aborted, true);
  assert.equal(eShownCharacter(page), 'Alt');
  assert.doesNotMatch(page.text('build-recs-main'), /First plan/, 'Hero\'s plan is not shown for Alt');
  assert.deepEqual(page.app.pobBridge.loadCharacterMemory('Alt').recommendationHistory || [], []);
});

test('RC14 P2 a Quick Help answer is dropped when the character changes while it is being made', async (t) => {
  const page = await openHero(t, { builds: [savedBuild('Alt', { helmet: 'Alt Crown' }), savedBuild('Hero')] });
  const asking = page.hold('POST /api/build/goal-triage');
  await page.click('.build-goal-quick-btn[data-goal="dying"]');
  await page.app.gameLogs(...eAsAlt);
  await page.idle();
  assert.equal(asking[0].entry.aborted, true);
  assert.equal(page.text('build-goal-result'), '');
});

test('RC14 P2 the player sees next to the result when nothing could be sent to the own agent', async (t) => {
  const agentQueueWarning = 'Your agent was not asked: its folder is not available.';
  const page = await openHero(t, {
    subTab: 'shopper',
    answers: {
      'POST /api/build/advise': eAdvice('Local plan', { agentQueueWarning }),
      'POST /api/build/goal-triage': { ok: true, headline: 'Best immediate moves:', recommendations: [{ title: 'More life', detail: '' }], agentQueueWarning },
    },
  });
  await page.click('build-generate-btn');
  assert.match(page.text('build-recs-main'), /⚠ Your agent was not asked: its folder is not available\..*Local plan/);
  await page.click('.build-goal-quick-btn[data-goal="dying"]');
  assert.match(page.text('build-goal-result'), /⚠ Your agent was not asked: its folder is not available\..*More life/);

  page.answer('POST /api/build/advise', eAdvice('Next plan'));
  await page.click('build-generate-btn');
  assert.doesNotMatch(page.text('build-recs-main'), /Your agent was not asked/, 'It was about the plan before');
});

// ------------------------------------------------------------------------------------------------------------
// Replies from the player's own agents
// ------------------------------------------------------------------------------------------------------------
/** Agent mode with a folder of its own, so that no other test finds these questions. */
const eAgentMode = (more = {}) => ({ aiMode: 'agent-inbox', checkLocalKbFirst: false, agentInboxDir: eFolder(), ...more });
/** The agent answers and the reply reaches the page. */
async function eAgentReplies(page, questionId, answer) {
  const seen = page.events.length;
  page.app.agentInbox.recordAnswer(questionId, { answer, agentName: 'Codex' });
  await page.app.waitFor(() => page.events.slice(seen).includes('agent:answer'), 'the reply to arrive');
  await page.idle();
}
test('RC14 P2 a Quick Help or Shopper reply stays with its character, also after a restart', async (t) => {
  const page = await openHero(t, { settings: eAgentMode() });
  await page.choose('build-goal-mode-select', 'api');
  await page.click('.build-goal-quick-btn[data-goal="dying"]');
  const [question] = page.app.agentInbox.listQuestions();
  assert.deepEqual([question.feature, question.characterName], ['goalTriage', 'Hero']);
  await eAgentReplies(page, question.id, 'Get more Life on your helmet.');
  const { id } = page.app.agentInbox.createQuestion({ feature: 'upgradeShopper', question: 'What should Hero buy?', characterName: 'Hero' });
  await eAgentReplies(page, id, 'Buy a better wand.');
  assert.match(page.text('build-main-content'), /Get more Life on your helmet\./);
  await page.click('.build-subtab-btn[data-bsub="shopper"]');
  assert.match(page.text('build-main-content'), /Buy a better wand\./);

  const again = await eRestart(t, page);
  assert.match(again.text('build-main-content'), /Get more Life on your helmet\.[\s\S]*Buy a better wand\./);
  assert.match(again.text('build-goal-agent-answers'), /^🤖 Codex .*Get more Life on your helmet\.$/);
  await again.click('#build-goal-agent-answers summary');
  assert.equal(again.visible('#build-goal-agent-answers .build-agent-answer-body'), true);
  assert.deepEqual(again.sent('pob:save-memory'), [], 'Both were delivered already');
});

test('RC14 P2 a reply about another character is kept for that character and not shown for this one', async (t) => {
  const page = await openHero(t, { settings: eAgentMode(), builds: [savedBuild('Alt', { helmet: 'Alt Crown' }), savedBuild('Hero')] });
  const shopping = page.app.agentInbox.createQuestion({ feature: 'upgradeShopper', question: 'What should Alt buy?', characterName: 'Alt' });
  const coaching = page.app.agentInbox.createQuestion({ feature: 'buildCoach', question: 'Which gem for Alt?', characterName: 'Alt' });
  await eAgentReplies(page, shopping.id, 'Alt needs a new wand.');
  await eAgentReplies(page, coaching.id, 'Alt needs a new gem.');
  assert.doesNotMatch(page.text('build-main-content'), /Alt needs/);
  assert.deepEqual(page.toasts, [
    ['Upgrade Shopper Reply Saved', 'Your agent answered a question about Alt. The reply is saved with that character\'s build.'],
    ['Build Coach Reply Saved', 'Your agent answered a question about Alt. The reply is saved in that character\'s coach chat.'],
  ]);

  await page.app.gameLogs(...eAsAlt);
  await page.idle();
  await page.click('.build-subtab-btn[data-bsub="shopper"]');
  assert.match(page.text('build-shopper-agent-answers'), /Alt needs a new wand\./);
  await page.click('.build-subtab-btn[data-bsub="coach"]');
  assert.match(page.text('build-coach-thread'), /Alt needs a new gem\./);
});

test('RC14 P2 a corrected reply replaces the first one, and the first one never comes back', async (t) => {
  const page = await openHero(t, { settings: eAgentMode(), subTab: 'shopper' });
  const { id } = page.app.agentInbox.createQuestion({ feature: 'upgradeShopper', question: 'What should Hero buy?', characterName: 'Hero' });
  // The first save is slow, so the corrected reply is stored before it.
  const saving = page.hold('pob:save-memory');
  await eAgentReplies(page, id, 'Buy the red wand.');
  await eAgentReplies(page, id, 'Correction: buy the blue wand.');
  assert.equal(saving.length, 2, 'Both replies are stored with the character');
  await saving[1].go();
  await saving[0].go();
  saving.stop();
  const answers = page.app.pobBridge.loadCharacterMemory('Hero').featureAnswers.upgradeShopper;
  assert.deepEqual(answers.map((a) => a.answer), ['Correction: buy the blue wand.']);
  assert.match(page.text('build-shopper-agent-answers'), /blue wand/);
  assert.doesNotMatch(page.text('build-shopper-agent-answers'), /red wand/);
});

test('RC14 P2 an Ask AI reply is never followed by the older version it corrected', async (t) => {
  const page = await openHero(t, { settings: eAgentMode() });
  await page.click('.tab-btn[data-tab="ask"]');
  await page.type('ask-input', 'Who drops Headhunter?');
  await page.click('ask-send-btn');
  const [{ id }] = page.app.agentInbox.listQuestions();
  // The first reply arrives while the page is not connected. After that the page asks for the replies it missed,
  // and the correction arrives before that list does.
  page.evaluate('state.eventSource.close()');
  page.app.agentInbox.recordAnswer(id, { answer: 'Only the red boss.', agentName: 'Codex' });
  const olderList = await page.evaluate("localFetch('/api/agent/questions')");
  const listing = page.hold('GET /api/agent/questions');
  page.evaluate('connectLocalEventStream()');
  await page.app.waitFor(() => page.evaluate('state.eventSource.isOpen'), 'the page to connect again');
  await eAgentReplies(page, id, 'Correction: only the blue boss.');
  while (listing.length) await listing.shift().answer(olderList);
  listing.stop();
  assert.match(page.text('ask-chat-thread'), /blue boss/);
  assert.doesNotMatch(page.text('ask-chat-thread'), /red boss/);

  const again = await eRestart(t, page);
  await again.click('.tab-btn[data-tab="ask"]');
  assert.equal(again.text('ask-chat-thread').match(/blue boss/g).length, 1, 'The reply is not repeated either');
  assert.doesNotMatch(again.text('ask-chat-thread'), /red boss/);
});

test('RC14 P2 a reply that mentions the ID of another question is not overwritten by the reply to that one', async (t) => {
  const page = await openHero(t, { settings: eAgentMode(), subTab: 'coach' });
  const ids = [];
  for (const question of ['Which gem first?', 'Which gem second?']) {
    await page.type('build-ask-input', question);
    await page.click('build-ask-send-btn');
    ids.push(page.app.agentInbox.listQuestions().find(({ id }) => !ids.includes(id)).id);
  }
  const [first, second] = ids;
  // Older versions asked without naming the character, so nothing ties this question to Hero's chat.
  const { id: nameless } = page.app.agentInbox.createQuestion({ feature: 'buildCoach', question: 'Is Comet good?' });
  const firstReply = `Arc details. More about this under ${second} and ${nameless}.`;
  await eAgentReplies(page, first, firstReply);
  await eAgentReplies(page, second, 'Orb of Storms details.');
  await eAgentReplies(page, nameless, 'Comet is fine.');
  const replies = page.app.pobBridge.loadCharacterMemory('Hero').chatMessages.filter((m) => m.role === 'assistant');
  assert.deepEqual(replies.map((m) => [m.questionId, m.text]), [[first, firstReply], [second, 'Orb of Storms details.']]);
  assert.match(page.text('build-coach-thread'), /Arc details\. More about this under.*Orb of Storms details\./);
  await page.click('.tab-btn[data-tab="ask"]');
  assert.match(page.text('ask-chat-thread'), /Comet is fine\./);
});

const eDaysAgo = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
/** A question that the player's agent answered while the app was closed. */
function eAnsweredBefore(agentInbox, question, days) {
  const { id, questionDir } = agentInbox.createQuestion({ feature: 'askAi', question });
  agentInbox.recordAnswer(id, { answer: `Reply to: ${question}`, agentName: 'Codex' });
  const file = path.join(questionDir, 'question.json');
  const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
  meta.answeredAt = meta.answer.answeredAt = eDaysAgo(days);
  fs.writeFileSync(file, JSON.stringify(meta));
  return id;
}

test('RC14 P2 replies that arrived while the app was closed are shown at the next start, even at the very first one', async (t) => {
  const settings = eAgentMode();
  const page = await openPage(t, {
    settings,
    beforeOpen: ({ agentInbox }) => {
      eAnsweredBefore(agentInbox, 'Who drops Headhunter?', 0);
      eAnsweredBefore(agentInbox, 'Where is the Grelwood?', 3);
    },
  });
  await page.receive('overlay:open-drawer', { tab: 'ask' });
  assert.match(page.text('ask-chat-thread'), /Reply to: Who drops Headhunter\?/);
  assert.doesNotMatch(page.text('ask-chat-thread'), /Grelwood/);
  await page.click('.tab-btn[data-tab="kb"]');
  assert.match(page.text('kb-list'), /📦 Archived Chat · 🤖 Codex \S+ Reply to: Where is the Grelwood\?$/, 'An old reply goes straight to the archive');
});

test('RC14 a reply that is older than everything in a full archive is not brought up again at every start', async (t) => {
  const archived = Array.from({ length: 120 }, (_, i) => ({ role: 'assistant', text: `Answer ${i}`, ts: eDaysAgo(2 + i / 100) }));
  const storage = new Map([['poe2_public_ask_chat_v1', JSON.stringify({ active: [], archived })]]);
  let id;
  const page = await openPage(t, { settings: eAgentMode(), storage, beforeOpen: ({ agentInbox }) => { id = eAnsweredBefore(agentInbox, 'Where is the Grelwood?', 9); } });
  await page.receive('overlay:open-drawer', { tab: 'ask' });
  assert.equal(page.visible('ask-last-answer-box'), false);
  assert.deepEqual(JSON.parse(storage.get('poe2_public_delivered_ask_v2')).entries.map(([questionId]) => questionId), [id]);
  assert.equal(JSON.parse(storage.get('poe2_public_ask_chat_v1')).archived.length, 120);
});

test('RC14 P2 a reply that could not be stored is offered again at the next start', async (t) => {
  const earlier = { role: 'user', text: 'What the player asked before.', ts: new Date().toISOString() };
  const storage = new Map([['poe2_public_ask_chat_v1', JSON.stringify({ active: [earlier], archived: [] })]]);
  const page = await openHero(t, { settings: eAgentMode(), storage });
  const shopping = page.app.agentInbox.createQuestion({ feature: 'upgradeShopper', question: 'What should Hero buy?', characterName: 'Hero' });
  const asking = page.app.agentInbox.createQuestion({ feature: 'askAi', question: 'Who drops Headhunter?' });
  page.answer('pob:save-memory', () => { throw new Error('The disk is full.'); });
  page.storageFull = true;
  await eAgentReplies(page, shopping.id, 'Buy a better wand.');
  await eAgentReplies(page, asking.id, 'Any high level boss.');
  const notSaved = ['Agent Reply Not Saved', 'Your agent replied, but the app could not save the reply. It is still in your Agent Answers folder, and the app will try again the next time it starts.'];
  assert.deepEqual(page.toasts, [notSaved, notSaved]);
  await page.click('.tab-btn[data-tab="ask"]');
  assert.match(page.text('ask-chat-thread'), /What the player asked before\./, 'A full storage does not hide the chat that is already saved');

  const again = await eRestart(t, page);
  assert.match(again.text('build-shopper-agent-answers') || again.el('build-shopper-agent-answers').textContent, /Buy a better wand\./);
  await again.click('.tab-btn[data-tab="ask"]');
  assert.match(again.text('ask-chat-thread'), /Any high level boss\./);
});

// ------------------------------------------------------------------------------------------------------------
// Bug reports are public
// ------------------------------------------------------------------------------------------------------------
const E_PRIVATE_FILE = 'C:\\Users\\Jane Doe\\Documents\\Path of Building\\Builds\\Jane Spark.xml';
const E_PUBLIC_FILE = 'C:\\Users\\<USER>\\Documents\\Path of Building\\Builds\\<BUILD_FILE>';
/** The title and the text on the GitHub page that was opened. */
function eIssue(page) {
  const url = new URL(page.app.opened.at(-1));
  assert.equal(url.origin + url.pathname, 'https://github.com/mistapitts/poe2-companion-public/issues/new');
  return [url.searchParams.get('title'), url.searchParams.get('body')];
}

test('RC14 P2 private details the player types into a bug report do not reach the public page', async (t) => {
  const page = await openHero(t, { builds: [savedBuild('Grafzeppelin'), savedBuild('Hero')] });
  // Wandermaus was played on this PC too, but has no saved build.
  await page.app.gameLogs(login(), enter('Clearfell Encampment'), levelUp('Wandermaus', 12), enter('Mawdun Quarry'));
  await page.app.gameLogs(login(), enter('Clearfell Encampment'), levelUp('Hero', 81));
  await page.idle();
  await page.click('.tab-btn[data-tab="settings"]');
  await page.click('settings-report-bug-btn');
  assert.match(page.el('feedback-review-body-input').value, /App Version:/);
  await page.type('feedback-review-title-input', 'Grafzeppelin cannot be imported');
  await page.type('feedback-review-body-input', [
    'Hero works, Wandermaus works too.',
    `The file is ${E_PRIVATE_FILE}`,
    'Write to jane.doe@example.com or Jane#1234.',
    'Page: https://example.com/builds?token=abcdef123456',
    'Cookie: POESESSID=0123456789abcdef0123456789abcdef',
    `Key: sk-${'k'.repeat(24)}`,
  ].join('\n'));
  await page.click('feedback-review-confirm-btn');

  assert.deepEqual(eIssue(page), ['[redacted] cannot be imported', [
    '[redacted] works, [redacted] works too.',
    `The file is ${E_PUBLIC_FILE}`,
    'Write to [redacted-email] or [redacted-account].',
    'Page: https://example.com/builds?[redacted]',
    'Cookie: POESESSID=[redacted]',
    'Key: [redacted-key]',
  ].join('\n')]);
  assert.equal(page.visible('feedback-review-modal'), false);
});

test('RC14 P2 a bug report drafted by the Build Coach is already clean when the player reviews it', async (t) => {
  const appFeedback = { kind: 'bug', area: 'import', severity: 'high', title: 'Grafzeppelin cannot be imported', detail: `Hero opened ${E_PRIVATE_FILE}`, evidence: `PoB2 stopped at ${E_PRIVATE_FILE}` };
  const page = await openHero(t, {
    subTab: 'coach',
    builds: [savedBuild('Grafzeppelin'), savedBuild('Hero')],
    answers: { 'POST /api/build/chat': { ok: true, edition: 'public', answer: 'This looks like a bug in the app.', appFeedback } },
  });
  const expectClean = () => {
    const text = page.el('feedback-review-body-input').value;
    assert.ok(text.includes(`\n[redacted] opened ${E_PUBLIC_FILE}\n`), text);
    assert.ok(text.includes(`\nPoB2 stopped at ${E_PUBLIC_FILE}\n`), text);
    assert.equal(page.el('feedback-review-title-input').value, '[Bug] (import) [redacted] cannot be imported');
  };
  await page.type('build-ask-input', 'Why can I not import my build?');
  await page.click('build-ask-send-btn');
  await page.click('.coach-open-gh-issue-btn');
  expectClean();
  await page.click('feedback-review-cancel-btn');

  await page.click('.tab-btn[data-tab="ask"]');
  await page.type('ask-input', 'Why can I not import my build?');
  await page.click('ask-send-btn');
  await page.click('.ask-coach-gh-issue-btn');
  expectClean();
  assert.deepEqual(page.app.opened, [], 'Nothing is opened before the player confirms');
});

// ------------------------------------------------------------------------------------------------------------
// Dictation belongs to the question it was spoken for
// ------------------------------------------------------------------------------------------------------------
/** Instead of OpenAI: each transcription is what that recording says. */
const eTranscribe = ({ audioBase64 }) => ({ ok: true, text: Buffer.from(audioBase64.split(',')[1], 'base64').toString('utf8') });
/** Ask AI is open and the microphone may be used. Without an OpenAI key the app records first and transcribes then. */
async function eOpenAsk(t, answers = {}) {
  const page = await openPage(t, {
    config: { jitSeen: { screenCapture: true, voiceDictation: true } },
    answers: { 'POST /api/transcribe': eTranscribe, 'POST /api/ask': { ok: true, provider: 'openrouter', model: 'test', answer: 'Use fire resistance.' }, ...answers },
  });
  await page.receive('overlay:open-drawer', { tab: 'ask' });
  return page;
}
async function eSpeak(page, words = '') {
  await page.click('mic-btn');
  await page.advance(3000);
  if (words) page.recorders.at(-1).words = words;
}
/** The player points at an item in the game and presses the Ask AI key: that starts another question. */
const eAskAboutItem = (page) => page.receive('overlay:open-ask', { itemText: 'Item Class: Helmets\nRarity: RARE\nNew Crown\nIron Crown', copyStatus: 'ok' });
const eQuestions = (page) => page.sent('POST /api/ask').map(({ question }) => question);

test('RC14 P2 Send waits for the words of a recording and sends the question once', async (t) => {
  const page = await eOpenAsk(t);
  const transcribing = page.hold('POST /api/transcribe');
  await page.type('ask-input', 'About the Titan:');
  await eSpeak(page, 'how do I beat him?');
  await page.click('ask-live-stop-btn');
  await page.click('ask-send-btn');
  await page.press('ask-input', 'Enter');
  await page.advance(20_000);
  assert.deepEqual(eQuestions(page), [], 'The question is not complete yet');
  assert.equal(page.text('ask-live-label'), 'Turning your recording into text…');
  assert.equal(page.track.stopped, true, 'The microphone is off');

  await transcribing[0].go();
  assert.deepEqual(eQuestions(page), ['About the Titan: how do I beat him?']);
  assert.equal(page.el('ask-input').value, '');
  assert.match(page.text('ask-chat-thread'), /About the Titan: how do I beat him\?.*Use fire resistance\./);

  // Send may also be the first click after speaking.
  await eSpeak(page, 'And the next boss?');
  await page.click('ask-send-btn');
  assert.equal(eQuestions(page).length, 1);
  await transcribing[1].go();
  assert.deepEqual(eQuestions(page).slice(1), ['And the next boss?']);
});

test('RC14 P2 words that were spoken for one question never end up in the next one', async (t) => {
  const page = await eOpenAsk(t);
  const transcribing = page.hold('POST /api/transcribe');
  await eSpeak(page, 'Where is the Titan?');
  await page.click('mic-btn');
  await eAskAboutItem(page);
  await page.type('ask-input', 'Is this good?');
  await transcribing[0].go();
  assert.equal(page.el('ask-input').value, 'Is this good?');
  assert.deepEqual(page.toasts.at(-1), ['Dictation Not Added', 'It belonged to your previous question: "Where is the Titan?"']);

  // The next recording may already run when the earlier words arrive.
  await eSpeak(page, 'For a Titan?');
  await page.click('mic-btn');
  await eAskAboutItem(page);
  await eSpeak(page, 'What is it worth?');
  await transcribing[1].go();
  assert.equal(page.recorders.at(-1).state, 'recording');
  await page.click('ask-send-btn');
  await transcribing[2].go();
  assert.deepEqual(eQuestions(page), ['Is this good? What is it worth?']);

  // Without a transcription it is the voice clip that must stay out of the next question.
  await eSpeak(page, 'Where is the next boss?');
  await page.click('mic-btn');
  await eAskAboutItem(page);
  await transcribing[3].answer(httpStatus(502, { error: 'OpenAI is busy' }));
  assert.equal(page.text('ask-attach-summary'), '✅ Attached & ready to send: 1 item');
  assert.deepEqual(page.toasts.at(-1), ['Dictation Not Added', 'The voice clip belonged to your previous question.']);
});

test('RC14 P2 a question is not sent when another one is started while it waits for its dictation', async (t) => {
  const page = await eOpenAsk(t);
  const transcribing = page.hold('POST /api/transcribe');
  await eSpeak(page, 'Where is the Titan?');
  await page.click('ask-send-btn');
  await eAskAboutItem(page);
  await transcribing[0].go();
  assert.deepEqual(eQuestions(page), []);
  assert.equal(page.text('ask-status'), 'Not sent, because a new question was started before your dictation was ready.');
  assert.equal(page.el('ask-input').value, '');
  assert.equal(page.text('ask-attach-summary'), '✅ Attached & ready to send: 1 item');
});

test('RC14 P2 Cancel while a question waits for its dictation sends nothing and keeps what was typed', async (t) => {
  const page = await eOpenAsk(t);
  const transcribing = page.hold('POST /api/transcribe');
  await page.type('ask-input', 'About the Titan');
  await eSpeak(page, 'never mind');
  await page.click('ask-send-btn');
  await page.click('ask-live-cancel-btn');
  assert.equal(transcribing[0].entry.aborted, true);
  await transcribing[0].go();
  assert.deepEqual(eQuestions(page), []);
  assert.equal(page.el('ask-input').value, 'About the Titan');
  assert.equal(page.text('ask-status'), 'Voice dictation cancelled. Your question was not sent.');

  await page.click('ask-send-btn');
  assert.deepEqual(eQuestions(page), ['About the Titan']);
});

test('RC14 P2 a recording without speech is reported, and the question goes out only when Send is clicked again', async (t) => {
  const page = await eOpenAsk(t);
  await page.type('ask-input', 'About the Titan');
  await eSpeak(page, '');
  await page.click('ask-send-btn');
  assert.deepEqual(eQuestions(page), []);
  assert.equal(page.text('ask-status'), 'Not sent, because no speech was picked up. Check your microphone, or click Send again to send your question without it.');
  await page.click('ask-send-btn');
  assert.deepEqual(eQuestions(page), ['About the Titan']);
});

test('RC14 P2 the microphone starts nothing new while the last words are being written down', async (t) => {
  const page = await eOpenAsk(t);
  const transcribing = page.hold('POST /api/transcribe');
  await eSpeak(page, 'Where is the Titan?');
  await page.click('mic-btn');
  await page.click('mic-btn');
  await page.advance(3000);
  assert.equal(page.recorders.length, 1);
  assert.equal(page.text('ask-status'), 'Your last recording is still being turned into text. Wait a moment or click Cancel.');
  await transcribing[0].go();
  assert.equal(page.el('ask-input').value, 'Where is the Titan?');
  assert.equal(page.text('ask-status'), 'Dictation ready. Check it, then press Enter or click Send.');
  assert.equal(page.text('mic-btn'), '🎤 Dictate');
});

test('RC14 P2 leaving Ask AI turns the microphone off, but words that are being written down still arrive', async (t) => {
  const page = await eOpenAsk(t);
  const transcribing = page.hold('POST /api/transcribe');
  await eSpeak(page, 'Where is the Titan?');
  await page.click('mic-btn');
  await page.click('.tab-btn[data-tab="kb"]');
  await transcribing[0].go();
  await page.click('.tab-btn[data-tab="ask"]');
  assert.equal(page.el('ask-input').value, 'Where is the Titan?');

  await eSpeak(page, 'And the next boss?');
  await page.click('.tab-btn[data-tab="kb"]');
  assert.equal(page.track.stopped, true);
  assert.equal(transcribing.length, 1, 'What was not finished is not sent anywhere');
  assert.deepEqual(page.toasts.at(-1), ['Voice Dictation Stopped', 'You left Ask AI before clicking Done Speaking, so the recording was dropped.']);
});

test('RC14 without a transcription the voice clip itself is sent with its question', async (t) => {
  const page = await eOpenAsk(t);
  const transcribing = page.hold('POST /api/transcribe');
  await page.type('ask-input', 'About the Titan');
  await eSpeak(page, 'how do I beat him?');
  await page.click('ask-send-btn');
  await page.advance(45_000);
  const [body] = page.sent('POST /api/ask');
  assert.equal(body.question, 'About the Titan');
  assert.equal(body.audioBase64 && eTranscribe(body).text, 'how do I beat him?');
  assert.equal(transcribing[0].entry.aborted, true, 'The transcription that took too long is given up');
  assert.equal(page.visible('ask-attach-bar'), false, 'The next question starts without it');
});

// With an OpenAI key the words appear while the player speaks. OpenAI first confirms each sentence and then sends
// its text, in parts and in any order.
const E_LIVE = { 'POST /api/transcribe/realtime-token': { ok: true, clientSecret: 'a-short-lived-key' }, 'POST https://api.openai.com/v1/realtime/calls': 'v=0' };
const eCommitted = (id) => ({ type: 'input_audio_buffer.committed', item_id: id });
const eDelta = (id, delta) => ({ type: 'conversation.item.input_audio_transcription.delta', item_id: id, delta });
const eCompleted = (id, transcript) => ({ type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript });
const eFailed = (id) => ({ type: 'conversation.item.input_audio_transcription.failed', item_id: id });
async function eHear(page, ...events) {
  for (const event of events) page.calls.at(-1).hear(event);
  await page.idle();
}

test('RC14 P2 live dictation is sent when all of its words are there, in the order they were spoken', async (t) => {
  const page = await eOpenAsk(t, E_LIVE);
  await eSpeak(page);
  await eHear(page, eCommitted('one'), eDelta('one', 'How'), eCommitted('two'), eCompleted('two', 'beat the'));
  assert.equal(page.el('ask-input').value, 'How beat the');
  await page.click('ask-send-btn');
  assert.deepEqual(page.calls[0].channel.sent, ['input_audio_buffer.commit'], 'The app asks for what was said last');
  await eHear(page, eCommitted('three'), eCompleted('three', 'Titan?'));
  assert.deepEqual(eQuestions(page), []);
  await eHear(page, eCompleted('one', 'How do I'));
  assert.deepEqual(eQuestions(page), ['How do I beat the Titan?']);
});

test('RC14 P2 live dictation with missing words is not sent before the player has checked it', async (t) => {
  const page = await eOpenAsk(t, E_LIVE);
  const notSent = 'Not sent yet, because some of your words may be missing. Check the text, then click Send again.';
  await eSpeak(page);
  await eHear(page, eCommitted('one'), eCompleted('one', 'Where is'), eCommitted('two'), eFailed('two'));
  await page.click('ask-send-btn');
  await eHear(page, { type: 'error', error: { message: 'buffer is empty' } });
  await page.advance(8000);
  assert.deepEqual([eQuestions(page), page.text('ask-status')], [[], notSent]);
  await page.type('ask-input', 'Where is the Titan?');
  await page.click('ask-send-btn');
  assert.deepEqual(eQuestions(page), ['Where is the Titan?']);

  // OpenAI may also never answer.
  await eSpeak(page);
  await eHear(page, eCommitted('three'), eDelta('three', 'And the next'));
  await page.click('ask-send-btn');
  await page.advance(8000);
  assert.deepEqual([eQuestions(page).length, page.text('ask-status')], [1, notSent]);
  assert.equal(page.el('ask-input').value, 'And the next');
});

test('RC14 P2 the player can correct live words while more of them arrive', async (t) => {
  const page = await eOpenAsk(t, E_LIVE);
  await page.type('ask-input', 'About bosses:');
  await eSpeak(page);
  await eHear(page, eCommitted('one'), eDelta('one', 'where is the tight'));
  assert.equal(page.el('ask-input').value, 'About bosses: where is the tight');
  await page.type('ask-input', 'About bosses: where is the Titan');
  await eHear(page, eDelta('one', ' in act two'), eCommitted('two'), eDelta('two', 'and who is next'));
  assert.equal(page.el('ask-input').value, 'About bosses: where is the Titan in act two and who is next');
  await page.type('ask-input', 'Hi. About bosses: where is the Titan in act two and who is next');
  await eHear(page, eCompleted('two', 'and who is next?'));
  assert.equal(page.el('ask-input').value, 'Hi. About bosses: where is the Titan in act two and who is next?');
});

test('RC14 when the live connection drops, the rest is recorded and added to the words before', async (t) => {
  const page = await eOpenAsk(t, E_LIVE);
  await eSpeak(page);
  await eHear(page, eCommitted('one'), eCompleted('one', 'Where is'));
  Object.assign(page.calls[0], { connectionState: 'failed' }).onconnectionstatechange();
  await page.idle();
  page.recorders[0].words = 'the Titan?';
  await page.click('ask-send-btn');
  assert.deepEqual(eQuestions(page), ['Where is the Titan?']);
});

// ------------------------------------------------------------------------------------------------------------
// Whispers, copying and snips
// ------------------------------------------------------------------------------------------------------------
async function eWhisperFrom(page, sender) {
  await page.app.gameLogs(logLine(`@From ${sender}: Hi, I would like to buy your Doom Loop Ring listed for 25 exalted in Standard (stash tab "Sell 1"; position: left 1, top 2)`));
  await page.idle();
}
const eReplyWith = (page, label) => page.click(page.all('#whisper-actions button').find((button) => button.textContent === label));
const eCopied = (page) => (page.app.clipboard.state.data['text/plain'] || '').toString();

test('RC14 the Copy button for a whisper never appears on the next whisper', async (t) => {
  const page = await openPage(t, { clientLog: logText(login(), enter('Clearfell Encampment')) });
  page.app.helper.replies.CHAT = 'focus-lost-after-copy';
  await eWhisperFrom(page, 'BuyerOne');
  const sending = page.hold('overlay:chat-command');
  await eReplyWith(page, 'Invite');
  await eWhisperFrom(page, 'BuyerTwo');
  await page.click('whisper-close-btn');
  await sending[0].go();
  sending.stop();
  assert.equal(page.text('whisper-sender'), 'BuyerTwo');
  assert.equal(page.all('.whisper-manual-copy-btn').length, 0);
  assert.equal(page.toasts.at(-1)[0], 'Not Sent: Invite (BuyerOne)');

  await eReplyWith(page, 'Invite');
  await page.click('.whisper-manual-copy-btn');
  assert.equal(eCopied(page), '/invite BuyerTwo');
});

test('RC14 the player hears about a lost clipboard, whether the reply was sent or not', async (t) => {
  const page = await openPage(t, { clientLog: logText(login(), enter('Clearfell Encampment')) });
  await eWhisperFrom(page, 'BuyerOne');
  const outcome = async (reply) => {
    page.app.helper.replies.CHAT = reply;
    await eReplyWith(page, 'Invite');
    return page.toasts.at(-1);
  };
  assert.match((await outcome('clipboard-restore-failed')).join(': '), /^Not Sent: Invite \(BuyerOne\): Not sent, and your Windows clipboard could not be put back/);
  assert.deepEqual(await outcome('sent-clipboard-restore-failed'), ['Sent: Invite', '/invite BuyerOne was sent, but what you had copied before could not be put back. Copy it again before you paste.']);
  assert.deepEqual(await outcome('sent'), ['Sent: Invite', '/invite BuyerOne']);
});

test('RC14 the sample whispers in Settings and in HUD edit mode send nothing to the game', async (t) => {
  const page = await openPage(t);
  for (const button of ['open-hud-edit-btn', 'test-whisper-btn']) {
    await page.receive('overlay:open-drawer', { tab: 'settings' });
    await page.click(button);
    await eReplyWith(page, 'Invite');
    assert.deepEqual(page.sent('overlay:chat-command'), [], button);
    assert.equal(page.toasts.at(-1)[0], 'Whisper Bar Preview');
  }
});

test('RC14 the app does not say "copied" when Windows refused the copy', async (t) => {
  const page = await openPage(t);
  await page.receive('overlay:open-drawer', { tab: 'regex' });
  await page.click('load-active-danger-btn');
  page.app.clipboard.state.busy = true;
  await page.click('regex-copy-btn');
  assert.deepEqual(page.toasts, [['Could Not Copy', 'Windows did not accept the copy. Another program may be using the clipboard. Try again.']]);
  page.app.clipboard.state.busy = false;
  await page.click('regex-copy-btn');
  assert.equal(page.toasts.at(-1)[0], 'Regex Copied');
  assert.equal(eCopied(page), page.el('regex-output').value);
});

test('RC14 P2 a snip the app cannot confirm is not read, and the player hears what to do instead', async (t) => {
  const unconfirmed = { ok: false, needsManualPaste: true, error: 'The app could not confirm that this is your snip.' };
  const page = await openPage(t, { answers: { 'overlay:scan-ritual-ocr': unconfirmed, 'verisium:scan-tome-ocr': unconfirmed, 'overlay:capture-screen-snip': unconfirmed } });
  const notRead = 'The app could not confirm that the new picture on your clipboard is this snip, so it was not read. Snip again, or ';
  await page.receive('overlay:open-drawer', { tab: 'price' });
  await page.click('#price-ritual-fallback-wrap summary');
  await page.click('price-ritual-ocr-btn');
  assert.equal(page.visible('price-ritual-result'), false);
  assert.equal(page.document.activeElement.id, 'price-ritual-name-input');
  assert.deepEqual(page.toasts.at(-1), ['Item Not Scanned', `${notRead}type the item name.`]);

  await page.click('.tab-btn[data-tab="guide"]');
  await page.click('.guide-subtab-btn[data-guide-sub="verisium"]');
  await page.click('verisium-scan-tome-btn');
  assert.deepEqual(page.toasts.at(-1), ['Tome Not Scanned', `${notRead}tick your recipes below by hand.`]);

  await page.click('.tab-btn[data-tab="ask"]');
  await page.click('ask-snip-btn');
  assert.deepEqual(page.toasts.at(-1), ['Screen Snip', unconfirmed.error]);
  assert.equal(page.visible('ask-attach-bar'), false);
});

test('RC14 a snip without readable text says so', async (t) => {
  const page = await openPage(t, { answers: { 'overlay:scan-ritual-ocr': { ok: true, text: '', lines: [] } } });
  await page.receive('overlay:open-drawer', { tab: 'price' });
  await page.click('#price-ritual-fallback-wrap summary');
  await page.click('price-ritual-ocr-btn');
  assert.match(page.text('price-ritual-result'), /^No item name detected\./);
});

// ------------------------------------------------------------------------------------------------------------
// Prices and rates
// ------------------------------------------------------------------------------------------------------------
/** Instead of poe.ninja: one price list per league. */
const eEconomy = (more = {}) => ({
  'GET /api/ninja/overview': (_body, _real, { query }) => ({ ok: true, league: query.league, category: 'Currency', divineExaltedRate: 100, rates: [{ name: `Orb of ${query.league}`, exaltedValue: 2, exaltedConversionVerified: true }], ...more }),
  'GET /api/ninja/search': (_body, _real, { query }) => ({ ok: true, league: query.league, query: query.q, totalMatches: 1, matchedCategories: 1, rates: [{ name: `Found in ${query.league}`, exaltedValue: 2, exaltedConversionVerified: true }] }),
});

test('RC14 prices of the league before never appear for the league that is selected now', async (t) => {
  const page = await openPage(t, { answers: eEconomy() });
  const loading = page.hold('GET /api/ninja/overview');
  const searching = page.hold('GET /api/ninja/search');
  await page.receive('overlay:open-drawer', { tab: 'ninja' });
  await page.type('ninja-search-input', 'orb');
  await page.advance(200);
  await page.choose('ninja-league-select', 'Standard');
  assert.deepEqual(searching.map(({ entry }) => entry.query.league), ['Conquerors of Wraeclast', 'Standard']);
  await searching[1].go();
  const shown = () => [/\bStandard\b/.test(page.text('ninja-meta')), /Conquerors/.test(page.text('ninja-meta')), page.all('#ninja-list .ninja-name').map((el) => el.textContent)];
  assert.deepEqual(shown(), [true, false, ['Found in Standard']]);
  await loading[0].go();
  await searching[0].go();
  assert.deepEqual(shown(), [true, false, ['Found in Standard']], 'Both answers are about the league before');

  await page.type('ninja-search-input', '');
  assert.equal(loading[1].entry.query.league, 'Standard');
  await loading[1].go();
  assert.deepEqual(shown(), [true, false, ['Orb of Standard']]);
});

test('RC14 small prices and low Divine rates are shown as they are, and an unknown rate is not guessed', async (t) => {
  const rates = [['Tiny Rune', 0.004], ['Small Rune', 0.02], ['Big Rune', 11]].map(([name, exaltedValue]) => ({ name, exaltedValue, exaltedConversionVerified: true }));
  const page = await openPage(t, { answers: eEconomy({ divineExaltedRate: 5.5, rates }) });
  await page.receive('overlay:open-drawer', { tab: 'ninja' });
  const prices = () => page.all('#ninja-list .currency-val').map((el) => el.textContent);
  assert.match(page.text('ninja-meta'), /\b1 Divine = 5\.5 ex(?:\s|$)/);
  assert.deepEqual(prices(), ['0.004 ex', '0.02 ex', '2 div (11 ex)']);

  await page.click('.tab-btn[data-tab="price"]');
  await page.click('#price-ritual-fallback-wrap summary');
  await page.type('price-ritual-name-input', 'Tiny Rune');
  await page.click('price-ritual-lookup-btn');
  assert.match(page.text('price-ritual-result'), /Tiny Rune Currency0\.004 ex$/);

  page.answer('GET /api/ninja/overview', eEconomy({ divineExaltedRate: null, rates })['GET /api/ninja/overview']);
  await page.click('.tab-btn[data-tab="ninja"]');
  await page.click('ninja-refresh-btn');
  assert.doesNotMatch(page.text('ninja-meta'), /Divine/);
  assert.deepEqual(prices(), ['0.004 ex', '0.02 ex', '11 ex']);
});

// ------------------------------------------------------------------------------------------------------------
// PoB2 Lab: anointment costs, support gems and the exported .build file
// ------------------------------------------------------------------------------------------------------------
const eGem = (name, tier, more) => ({ name, tier, dpsDeltaPct: 10 - tier, ...more });
const eLab = {
  LOAD_XML: { ok: true },
  LAB_REPORT: {
    ok: true,
    supportGems: { mainSkill: 'Spark', socketGroupIndex: 1, availableNow: [eGem('Controlled Destruction', 1), eGem('Rapid Casting', 3)], lineageSupports: [eGem('Dialla\'s Desire', 0, { lineage: true })] },
    additionalSkillSupports: [{ mainSkill: 'Orb of Storms', socketGroupIndex: 2, availableNow: [eGem('Rapid Casting', 3)] }],
    anointments: [{ name: 'Lightning Rod', emotions: ['Ire', 'Ire', 'Ire'], dpsDeltaPct: 5 }, { name: 'Glass Cannon', emotions: ['Guilt', 'Guilt', 'Guilt'], dpsDeltaPct: 4 }],
  },
};
/** Hero's Lab is open and calculated. `answers` are more replies of the PoB2 worker, by command. */
async function eOpenLab(t, { answers = {}, emotionPrices = { ok: true, exaltedConversionVerified: true, divineExaltedRate: 100, emotions: {} } } = {}) {
  const page = await openHero(t, { subTab: 'lab', answers: { 'GET /api/build/emotion-prices': emotionPrices } });
  page.pobRequests = [];
  page.app.pob.answer = (command) => { page.pobRequests.push(command); return structuredClone({ ...eLab, ...answers }[command.cmd]); };
  await page.click('build-lab-refresh-btn');
  return page;
}

test('RC14 anointment costs use the real Divine rate, and only Exalted when it is unknown', async (t) => {
  const costs = async (divineExaltedRate) => {
    const emotions = { ire: { fullName: 'Liquid Ire', exaltedValue: 80 }, guilt: { fullName: 'Liquid Guilt', exaltedValue: 0.007 } };
    const page = await eOpenLab(t, { emotionPrices: { ok: true, exaltedConversionVerified: true, divineExaltedRate, emotions } });
    return page.all('.anoint-dropdown summary .gold-text').map((el) => el.textContent);
  };
  assert.deepEqual(await costs(null), ['240 ex', '0.021 ex']);
  assert.deepEqual(await costs(5), ['48 div (~240 ex)', '0.021 ex']);
});

test('RC14 Max Gem Tier unticks the supports it hides, for every skill', async (t) => {
  const page = await eOpenLab(t);
  const ticked = () => page.all('#build-lab-content .export-select-chk[data-exp-kind="supports"]').filter((box) => box.checked).map((box) => `${box.dataset.expName} for ${box.dataset.expTargetSkill}`);
  for (const details of page.all('#build-lab-content [data-lab-sec="supports"] details')) await page.click(details.querySelector('summary'));
  for (const box of page.all('#build-lab-content .export-select-chk[data-exp-kind="supports"]')) await page.click(box);
  assert.deepEqual(ticked().sort(), ["Controlled Destruction for Spark", "Dialla's Desire for Spark", 'Rapid Casting for Orb of Storms', 'Rapid Casting for Spark']);

  await page.choose('build-lab-tier-filter', '2');
  assert.deepEqual(ticked(), ['Controlled Destruction for Spark', "Dialla's Desire for Spark"], 'A lineage support has no tier');
  await page.click('#build-sub-lab .build-export-open-btn');
  await page.click('build-exp-save-btn');
  const { selectedSupports } = page.pobRequests.find(({ cmd }) => cmd === 'EXPORT_POE2_BUILD');
  assert.deepEqual(selectedSupports.map(({ name }) => name), ['Controlled Destruction', "Dialla's Desire"], 'What the player cannot see is not exported');

  await page.choose('build-lab-tier-filter', '0');
  assert.deepEqual(ticked(), ['Controlled Destruction for Spark', "Dialla's Desire for Spark"], 'Nothing is ticked again by itself');
});

test('RC14 the export says where the file is and which supports are not in it', async (t) => {
  const spark = 'Metadata/Items/Gems/SkillGemSpark';
  const destruction = { id: 'Metadata/Items/Gems/SupportGemControlledDestruction', target_skill_id: spark, target_skill_name: 'Spark', target_skill_occurrence: 1 };
  const page = await eOpenLab(t, {
    answers: {
      EXPORT_POE2_BUILD: {
        ok: true, treeVersion: '1.0', mainSkillId: spark, fullBuildObj: { name: 'Hero', passives: [], inventory_slots: [], skills: [{ id: spark }] },
        addedEntries: { passives: [], items: [], supports: [destruction] },
        skippedSupports: [{ name: 'Rapid Casting', targetSkill: 'Orb of Storms', reason: 'That skill is switched off or no longer in this build.' }],
      },
    },
  });
  // The Documents folder Windows names, not one guessed from the user folder.
  const exportsDir = path.join(page.app.dir, 'documents', 'PoE2 Companion Exports');
  t.after(() => fs.rmSync(exportsDir, { recursive: true, force: true }));
  await page.click('#build-sub-lab .build-export-open-btn');
  assert.match(page.text('build-export-drawer'), /Saves to Documents\\PoE2 Companion Exports\. To use it in game, copy the file into PoE 2's BuildPlanner folder or import it there\./);
  await page.click('build-exp-save-btn');

  const [fileName] = fs.readdirSync(exportsDir);
  assert.equal(page.text('build-exp-status'), `✓ Saved ${fileName} in Documents\\PoE2 Companion Exports (+0 passives, +1 supports, +0 gear notes). To use it in game, copy it into PoE 2's BuildPlanner folder or import it there.`);
  assert.equal(page.text('build-exp-skipped'), '⚠ 1 support not added:• Rapid Casting → Orb of Storms: That skill is switched off or no longer in this build.');
  assert.deepEqual(page.toasts.at(-1), ['.build File Saved — 1 Support Not Added', `${fileName} is in Documents\\PoE2 Companion Exports.`]);
});

// ------------------------------------------------------------------------------------------------------------
// Updates
// ------------------------------------------------------------------------------------------------------------
test('RC14 an update is offered only when the app knows its own version', async (t) => {
  const latest = 'GET https://api.github.com/repos/mistapitts/poe2-companion-public/releases/latest';
  const { version } = require('../package.json');
  const page = await openPage(t, { answers: { 'overlay:get-app-version': '', [latest]: { tag_name: 'v99.0.0', assets: [] } } });
  await page.receive('overlay:open-drawer', { tab: 'settings' });
  await page.click('check-updates-now-btn');
  assert.equal(page.visible('update-banner'), false);
  assert.equal(page.toasts.at(-1)[0], 'Update Check Unavailable');

  page.answer('overlay:get-app-version', version);
  page.answer(latest, { tag_name: `v${version}`, assets: [] });
  await page.click('check-updates-now-btn');
  assert.deepEqual(page.toasts.at(-1), ['Up to Date', `You are running the latest version (v${version}).`]);
  page.answer(latest, { tag_name: 'v99.0.0', assets: [] });
  await page.click('check-updates-now-btn');
  assert.match(page.text('update-banner'), /New Update Available \(v99\.0\.0\)/);
});

/** Hero logs out and the player imports the character he is about to play. PoB2 gives only the hash of its name. */
async function eImportNewCharacter(t, options) {
  const page = await openHero(t, options);
  await page.app.gameLogs(login());
  await page.idle();
  await eImportFromPob(page, { name: 'Stranger', helmet: 'New Crown', level: 91 }, 'Hero');
  assert.match(page.text('build-char-summary'), /^Stormweaver #[0-9a-f]{4} /);
  return page;
}
const eLevelUpAsStranger = async (page) => { await page.app.gameLogs(enter('Clearfell Encampment'), levelUp('Stranger', 92)); await page.idle(); };

test('RC14 P2 a reply to a question asked before the character had a name still reaches that character', async (t) => {
  const page = await eImportNewCharacter(t, { settings: eAgentMode() });
  const label = page.app.pobBridge.listSavedBuilds().map((b) => b.characterName).find((name) => name !== 'Hero');
  const ask = (feature, more) => page.app.agentInbox.createQuestion({ feature, question: 'What next?', characterName: label, ...more }).id;
  const [shopper, coach] = [ask('upgradeShopper'), ask('buildCoach', { zone: 'Build Coach' })];
  await eLevelUpAsStranger(page);
  assert.deepEqual(eSavedHelmets(page), { Hero: 'Old Crown', Stranger: 'New Crown' });

  await eAgentReplies(page, shopper, 'Buy the red wand.');
  await eAgentReplies(page, coach, 'Rapid Casting details.');
  const { featureAnswers, chatMessages } = page.app.pobBridge.loadCharacterMemory('Stranger');
  assert.deepEqual([featureAnswers.upgradeShopper.map((a) => a.answer), chatMessages.map((m) => m.text)], [['Buy the red wand.'], ['Rapid Casting details.']]);
  await page.click('.build-subtab-btn[data-bsub="shopper"]');
  assert.match(page.text('build-shopper-agent-answers'), /red wand/);
  await page.click('.build-subtab-btn[data-bsub="coach"]');
  assert.match(page.text('build-coach-thread'), /Rapid Casting details\./);
  assert.deepEqual(fs.readdirSync(path.join(page.app.userData, 'builds')).filter((name) => name.startsWith('Stormweaver')), []);
});

test('RC14 the player hears that a plan and Quick Help stopped because the build changed', async (t) => {
  const page = await eImportNewCharacter(t);
  const asking = [page.hold('POST /api/build/advise'), page.hold('POST /api/build/goal-triage')];
  await page.click('.rotation-skill-chk');
  await page.click('.build-goal-quick-btn[data-goal="dying"]');
  await page.click('.build-subtab-btn[data-bsub="shopper"]');
  await page.click('build-generate-btn');
  await eLevelUpAsStranger(page);
  assert.deepEqual(asking.map(([held]) => held.entry.aborted), [true, true]);
  assert.deepEqual(page.toasts.at(-1), ['Upgrade Shopper and Quick Help Stopped', 'Your character or build changed before the answer was ready. Ask again for the build that is open now.']);
});

test('RC14 P2 a finished Shopper plan stays when the game log names the character of the open build, and only then', async (t) => {
  const plan = { summary: 'Life first', shoppingOptions: { A: { title: 'Life helmet', items: [] } }, recommendedOption: 'A' };
  for (const [nextLogin, isKept] of [[eLevelUpAsStranger, true], [async (page) => { await page.app.gameLogs(...eAsAlt); await page.idle(); }, false]]) {
    const page = await eImportNewCharacter(t, { builds: [savedBuild('Alt', { helmet: 'Alt Crown' }), savedBuild('Hero')], answers: { 'POST /api/build/advise': { ok: true, plan } } });
    await page.click('.rotation-skill-chk');
    await page.click('.build-subtab-btn[data-bsub="shopper"]');
    await page.click('build-generate-btn');
    await page.idle();
    assert.match(page.text('build-recs-main'), /Life helmet/);
    await nextLogin(page);
    assert.deepEqual([eShownCharacter(page), page.text('build-recs-main').includes('Life helmet')], [isKept ? 'Stranger' : 'Alt', isKept]);
  }
});

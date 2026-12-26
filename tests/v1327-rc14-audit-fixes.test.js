'use strict';

// One reproduction for each release blocker of the two RC13 audits ("Opus" and "Sol"), in the order of the reports.
// Every test takes the path the app takes: the running main process on Electron's real API, its own hub over HTTP and,
// for "in the window", the overlay's own page. Only the internet, the native helper process and PoB2 are replaced.
// The other v1327-rc14-*.test.js files cover the same areas in more depth.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const zlib = require('node:zlib');
const isolated = require('./helpers/isolated-env');

const { checkElectronUsage } = require('./helpers/electron-api');
const { jpegDataUrlOf, makePng, startMainApp } = require('./helpers/main-app');
const { fBuildRelease, fNoSevenZip, fPackZip, fPkg, fVerify } = require('./helpers/release-fixture');
const win = require('./helpers/renderer-page');

const ROOT = path.join(__dirname, '..');
const windowsOnly = process.platform === 'win32' ? false : 'Windows paths';
const reply = (body) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

const BUILD = {
  characterName: 'Hero', level: 85, className: 'Ranger', mainSkillName: 'Lightning Spear', skills: [],
  stats: { life: 2200, energyShield: 200, fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 0 },
  equipped: { Boots: { name: 'Old Boots', baseType: 'Trimmed Greaves', rarity: 'RARE', mods: [] } },
};
const savedBuild = (characterName, more = {}) => ({ ...BUILD, characterName, saveRev: 1, parserVersion: 2, pobQuestBuffs: [], importedAt: '2026-12-01T10:00:00.000Z', ...more });
const pobXml = (name, { items = '', notes = '' } = {}) => `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>${notes}
<Build level="80" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="1"/>
${win.pobImportTag(name)}
<Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" mainActiveSkill="1"><Gem nameSpec="Spark" level="16" enabled="true"/></Skill></SkillSet></Skills>
<Items activeItemSet="1">${items}<ItemSet id="1"><Slot name="Helmet" itemId="1"/></ItemSet></Items>
</PathOfBuilding2>`;
const pobCode = (...args) => zlib.deflateSync(Buffer.from(pobXml(...args))).toString('base64url');

// Lines as the game writes them.
const line = (message, level = 'INFO') => `2026/12/22 10:00:00 123456 cffb0734 [${level} Client 4242] ${message}`;
const LOGIN = [line('Async connecting to lon01.login.pathofexile2.com:21269'), line('Connected to lon01.login.pathofexile2.com in 31ms.')];
const enter = (zone) => [line('Got Instance Details from login server', 'DEBUG'), line(`[SCENE] Set Source [${zone}]`), line(`: You have entered ${zone}.`)];
const levelUp = (name, level) => line(`: ${name} (Huntress) is now level ${level}`);
const logText = (...lines) => lines.flat().map((l) => `${l}\r\n`).join('');

const { isOfficialExchangeRequest } = require('./helpers/fake-internet');

/** Answers for the internet, and remembers what the app asked it. */
function fakeInternet(t) {
  const realFetch = globalThis.fetch;
  const net = {
    realFetch,
    requests: [],
    prices: async () => { throw new Error('official exchange history is down'); },
    trade: async (url) => reply(/\/search\//.test(url) ? { id: 'q1', total: 0, result: [] } : { result: [] }),
    ai: async () => ({ answer: 'Fine.' }),
    /** Price caps of the Trade searches so far. */
    caps: () => net.requests.filter((r) => /\/search\//.test(r.url)).map((r) => r.body.query.filters.trade_filters.filters.price),
    paid: () => net.requests.filter((r) => /openrouter/.test(r.url)).length,
  };
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = String(input?.url || input);
    if (new URL(url).hostname === '127.0.0.1') return realFetch(input, init);
    net.requests.push({ url, body: typeof init.body === 'string' ? JSON.parse(init.body) : null });
    if (isOfficialExchangeRequest(url,init)) return net.prices(url);
    if (/pathofexile\.com/.test(url)) return net.trade(url);
    if (/openrouter\.ai/.test(url)) return reply({ choices: [{ message: { content: JSON.stringify(await net.ai()) }, finish_reason: 'stop' }] });
    throw new Error(`Unexpected request to ${url}`);
  });
  return net;
}

/** Talks to the hub of a running app like the window and local agents do. */
async function connectToHub(app, realFetch = globalThis.fetch) {
  const { port } = app.hubServer.address();
  const headers = { 'content-type': 'application/json', 'x-poe2-local-token': await app.invoke('overlay:get-local-api-token') };
  const call = async (route, body) => {
    const res = await realFetch(`http://127.0.0.1:${port}${route}`, body ? { method: 'POST', headers, body: JSON.stringify(body) } : { headers });
    return { status: res.status, body: await res.json() };
  };
  return { call, port, headers };
}

/**
 * The running app without its window. `settings` are the hub settings an earlier version left on disk, `withAi` enters
 * an API key in the settings, `net` answers for the internet, and `call` talks to the app's hub like the window does.
 */
async function startApp(t, { settings, withAi = false, ...options } = {}) {
  const net = fakeInternet(t);
  const files = { ...options.files, ...(settings ? { 'data/settings.json': settings } : {}) };
  const app = await startMainApp(t, { ...options, files });
  const hub = await connectToHub(app, net.realFetch);
  if (withAi) assert.equal((await hub.call('/api/settings', { aiMode: 'api', aiProvider: 'openrouter', apiKey: 'test-key-for-a-fake-provider', goalTriageMode: 'api' })).status, 200);
  return Object.assign(app, { net, ...hub });
}
const questionsIn = (dir) => { try { return fs.readdirSync(path.join(dir, 'questions')); } catch { return []; } };
const homeInbox = () => path.join(process.env.USERPROFILE, 'Documents', 'PoE2-Companion-Inbox');

// ---------------------------------------------------------------- P1: release blockers

test('RC14 audit, Opus P1-1: a snip, a pasted picture and a copied PoB2 code arrive through the Electron 45 clipboard', async (t) => {
  for (const file of ['main.js', 'pob-bridge.js']) {
    assert.deepEqual(checkElectronUsage(fs.readFileSync(path.join(ROOT, 'overlay', file), 'utf8')), [], `${file} only uses what electron.d.ts offers`);
  }
  const app = await startApp(t);
  const pasted = makePng(10, 10, 1);
  const snip = makePng(40, 20, 5);
  app.clipboard.setPicture(pasted);
  assert.equal((await app.invoke('overlay:read-clipboard-image')).dataUrl, jpegDataUrlOf(pasted));

  app.onOpenExternal = () => {
    app.helper.replies.IS_SNIP_ACTIVE = '1';
    setTimeout(() => { app.clipboard.setPicture(snip); app.helper.replies.IS_SNIP_ACTIVE = '0'; }, 700);
  };
  assert.deepEqual(await app.invoke('overlay:capture-screen-snip'), { ok: true, dataUrl: jpegDataUrlOf(snip) });

  await app.pobBridge.startGuideSession('Hero');
  app.clipboard.setText(pobCode('Hero'));
  await app.waitFor(() => app.sentTo('overlay:pob-imported').length > 0, 'the copied build');
  assert.equal((await app.invoke('pob:load-build', 'Hero')).build.level, 80);
  app.pobBridge.stopGuideSession();
});

test('RC14 audit, Opus P1-2: ticked support gems reach the exported .build file although PoB2 names no group numbers', async (t) => {
  const app = await startApp(t);
  const spark = 'Metadata/Items/Gems/SkillGemSpark';
  const support = 'Metadata/Items/Gems/SupportGemControlledDestruction';
  // The shape the real worker answers with; v1327-rc14-build-planner.test.js compares it with an installed PoB2.
  app.pob.answer = async () => ({
    ok: true,
    fullBuildObj: { name: 'Hero', skills: [{ id: spark }, { id: spark }], passives: [], inventory_slots: [] },
    addedEntries: {
      passives: [], items: [],
      supports: [{ id: support, name: 'Controlled Destruction', target_skill_id: spark, target_skill_name: 'Spark', target_skill_group_index: 5, target_skill_occurrence: 2 }],
    },
  });
  const res = await app.invoke('pob:export-build-planner', { characterName: 'Hero', rawXml: pobXml('Hero'), buildName: 'Hero', selectedSupports: [{ name: 'Controlled Destruction', targetSkill: 'Spark', targetSkillGroupIndex: 5 }] });
  assert.equal(res.ok, true, res.error);
  assert.deepEqual([res.counts.addedSupports, res.counts.skippedSupports], [1, 0]);
  const [first, second] = JSON.parse(fs.readFileSync(res.filePath, 'utf8')).skills;
  assert.deepEqual([first.support_skills, second.support_skills.length], [undefined, 1], 'Only the second Spark was ticked');
  assert.match(res.dirLabel, /^Documents\\PoE2 Companion Exports$/, 'The window can say where the file really is');
});

test('RC14 audit, Opus P1-3: the Build Coach gets all five lookups answered', async (t) => {
  const app = await startApp(t, { withAi: true });
  const asked = [];
  app.pob.answer = async (payload) => { asked.push(payload.queryType); return { ok: true, rows: [] }; };
  const lookups = ['skills', 'gems', 'nodes', 'uniques', 'stats'].map((queryType) => ({ kind: 'query', queryType, query: 'cold' }));
  app.net.ai = async () => ({ answer: 'Let me look that up.', simRequests: lookups });
  const { body } = await app.call('/api/build/chat', { build: BUILD, question: 'What next?' });
  assert.deepEqual(body.simRequests, lookups);
  for (const request of body.simRequests) assert.equal((await app.invoke('pob:engine-query', { rawXml: pobXml('Hero'), ...request })).ok, true);
  assert.deepEqual(asked, ['skills', 'gems', 'nodes', 'uniques', 'stats']);
});

test('RC14 audit, Opus P1-3 in the window: the Build Coach runs all five lookups, and a turn without an answer is an error', async (t) => {
  const lookups = ['skills', 'gems', 'nodes', 'uniques', 'stats'].map((queryType) => ({ kind: 'query', queryType, query: 'cold' }));
  const page = await win.openHero(t, {
    subTab: 'coach',
    settings: win.WITH_AI,
    ai: [{ answer: 'Let me look that up.', simRequests: lookups }, { answer: 'Take Heartstopper.' }, { answer: '', simRequests: [lookups[2]] }],
    answers: { 'pob:engine-query': { ok: true, rows: [] } },
  });
  const ask = async (question) => { await page.type('build-ask-input', question); await page.click('build-ask-send-btn'); };
  await ask('What next?');
  assert.deepEqual(page.sent('pob:engine-query').map((q) => q.queryType), ['skills', 'gems', 'nodes', 'uniques', 'stats']);
  assert.match(page.text('build-coach-thread'), /Take Heartstopper\./);

  page.answer('pob:engine-query', { ok: false, error: 'PoB2 did not answer' });
  await ask('And after that?');
  assert.match(page.text('build-coach-live-trace'), /could not answer.*PoB2 did not answer/);
  assert.equal(page.el('build-ask-input').value, 'And after that?', 'The question is kept');
});

test('RC14 audit, Opus P1-4 and Sol P1-03: a network folder saved as inbox never stops the app, and cannot be saved again', { skip: windowsOnly }, async (t) => {
  // What RC13 left on disk after a failed save: the feature folder is not even in use.
  const settings = { aiMode: 'agent-inbox', agentInboxDir: '\\\\nas\\games\\inbox', agentSingleInbox: true, agentFeatureInboxes: { askAi: '\\\\nas\\games\\ask' } };
  const app = await startApp(t, { settings });
  assert.deepEqual(app.errorBoxes, []);
  const { body } = await app.call('/api/settings');
  assert.match(body.agentInboxWarnings[0].message, /cannot be used/);
  assert.equal((await app.call('/api/settings', { agentInboxDir: homeInbox(), agentFeatureInboxes: { askAi: '' } })).status, 200, 'It can be repaired in the app');

  const file = path.join(app.userData, 'data', 'settings.json');
  const before = fs.readFileSync(file, 'utf8');
  const bad = await app.call('/api/settings', { agentSingleInbox: true, agentFeatureInboxes: { askAi: '\\/nas/games/ask' } });
  assert.equal(bad.status, 400);
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'A refused save leaves nothing behind for the next start');
});

test('RC14 audit, Sol P1-01: quitting waits for the clipboard to be put back and says when that failed', async (t) => {
  const app = await startApp(t);
  let ended = false;
  app.helper.onInputClosed = (proc) => { setTimeout(() => { ended = true; proc.exit(1); }, 2700); };
  app.quit();
  await app.waitFor(() => app.quits > 0, 'the app to quit');
  assert.equal(ended, true, 'RC13 ended the helper after 1.8 seconds, while it held the only copy');
  assert.equal(app.helper.proc.killed, false);
  assert.match(app.errorBoxes[0].content, /could not confirm that your clipboard was put back/, 'RC13 took exit code 1 for success');
});

test('RC14 audit, Sol P1-02: quitting stops the F2 watcher and running hotkey checks before it waits for anything', async (t) => {
  const app = await startApp(t, { rendererReady: false });
  const gameConfig = path.join(app.dir, 'documents', 'My Games', 'Path of Exile 2', 'poe2_production_Config.ini');
  fs.mkdirSync(path.dirname(gameConfig), { recursive: true });
  fs.writeFileSync(gameConfig, '[ACTION_KEYS]\nuser_input_mode=wasd\n');
  app.send('overlay:renderer-ready');
  await app.waitFor(() => app.helper.sent('WATCH_POE2_KEY').some((c) => c.arg === 'F2'), 'the F2 watcher');

  let answerFocus;
  app.helper.replies.TITLE = () => new Promise((resolve) => { answerFocus = () => resolve('Path of Exile 2'); });
  const focusCheck = app.pollFocus();
  let finishPob;
  app.pob.closeResult = () => new Promise((resolve) => { finishPob = resolve; });
  app.quit();
  assert.equal(app.helper.sent('WATCH_POE2_KEY').at(-1).arg, 'OFF');
  await app.waitFor(() => answerFocus && finishPob, 'the running check and the PoB2 worker');
  answerFocus();
  await focusCheck;
  app.helper.emit('EVENT|POE2_KEY|F2|100:200');
  await app.sleep(30);
  assert.deepEqual([app.hotkeys.size, app.sentTo('overlay:open-price-check').length], [0, 0], 'RC13 registered F5 to F7 again');
  finishPob({ ok: true, workerExited: true, profileRemoved: true });
  await app.waitFor(() => app.quits > 0, 'the app to quit');
});

test('RC14 audit, Sol P1-04: "Hero_" and "Hero" keep their own builds, also the ones older versions mixed up', async (t) => {
  const app = await startApp(t, { files: { 'builds/Hero.json': savedBuild('Hero_', { level: 61 }) } });
  assert.equal((await app.invoke('pob:save-build', savedBuild('Hero', { level: 12 }))).ok, true);
  const levels = await Promise.all(['Hero_', 'Hero'].map(async (name) => (await app.invoke('pob:load-build', name)).build.level));
  assert.deepEqual(levels, [61, 12]);
});

// ---------------------------------------------------------------- P2: blocking (Opus)

test('RC14 audit, Opus blocking 1: a disconnect keeps the character, marked as not confirmed', async (t) => {
  const app = await startApp(t, { clientLog: logText(LOGIN, enter('Clearfell'), levelUp('Hero', 12)) });
  await app.gameLogs(line('Abnormal disconnect: An unexpected disconnection occurred.'), LOGIN);
  const seen = app.sentTo('overlay:character-updated').at(-1);
  assert.deepEqual([seen?.name, seen?.level, seen?.identityConfirmed], ['Hero', 12, false], 'RC13 sent null, which cleared the loaded build');
  assert.equal(app.readConfig().autoCharacter.name, 'Hero');
});

test('RC14 audit, Opus blocking 2: correct Chaos Inoculation advice reaches the player', async (t) => {
  const app = await startApp(t, { withAi: true });
  const good = ['Refund the life nodes and take Energy Shield', 'Never allocate life nodes', 'Use Energy Shield Flasks when you are below 50% life'];
  app.net.ai = async () => ({ headline: 'Stay alive', recommendations: [...good, 'Get more maximum Life on your rings'].map((title) => ({ source: 'PoB2 Lab', title, detail: '' })) });
  const { body } = await app.call('/api/build/goal-triage', { goal: 'dying', build: { ...BUILD, isCiBuild: true } });
  assert.deepEqual(body.recommendations.map((r) => r.title), good, 'RC13 removed the first three as well');
});

test('RC14 audit, Opus blocking 3: an "Instant ($0)" click asks no agent and needs no inbox folder', async (t) => {
  const app = await startApp(t, { settings: { aiMode: 'agent-inbox', agentInboxDir: homeInbox() } });
  const click = () => Promise.all([
    app.call('/api/build/goal-triage', { goal: 'dying', build: BUILD }),
    app.call('/api/build/advise', { budget: '50 ex', build: BUILD }),
  ]);
  for (const { status, body } of await click()) assert.deepEqual([status, body.ok, body.agentQuestionId], [200, true, null]);
  assert.deepEqual(questionsIn(homeInbox()), []);

  fs.rmSync(homeInbox(), { recursive: true });
  fs.writeFileSync(homeInbox(), 'a file is in the way');
  t.after(() => fs.rmSync(homeInbox()));
  for (const { status, body } of await click()) assert.deepEqual([status, body.ok], [200, true], 'RC13 answered with an error');
});

test('RC14 audit, Opus blocking 4: an option for "10 - 20 ex" fits a budget of 20 ex', async (t) => {
  const app = await startApp(t);
  const titles = async (cost) => {
    const option = { title: 'Good Belt', totalEstimatedCost: cost, items: [{ slot: 'Belt', title: 'Good Belt', estimatedCost: cost }] };
    const { body } = await app.call('/api/build/goal-triage', { goal: 'budget', budgetText: '20 ex', build: BUILD, shopperPlan: { recommendedOption: 'A', shoppingOptions: { A: option } } });
    return body.recommendations.map((r) => r.title).join(' ');
  };
  assert.match(await titles('10 - 20 ex'), /Good Belt/);
  assert.doesNotMatch(await titles('-10 ex'), /Good Belt/);
});

test('RC14 audit, Opus blocking 5: switching a whole skill group off is a valid calculation', async (t) => {
  const app = await startApp(t, { withAi: true });
  const toggles = [{ action: 'toggle', skillGroupIndex: 2, enabled: false }, { action: 'toggle', skillGroupName: 'Herald of Ice', enabled: false }];
  app.net.ai = async () => ({ answer: '', simRequests: toggles.map((change) => ({ kind: 'whatif', gemChanges: [change] })) });
  const { status, body } = await app.call('/api/build/chat', { build: BUILD, question: 'Do I need the herald?' });
  assert.equal(status, 200, `RC13 failed the whole answer: ${body.error}`);
  const sent = [];
  app.pob.answer = async (payload) => { sent.push(...payload.gemChanges); return { ok: true }; };
  for (const request of body.simRequests) await app.invoke('pob:engine-simulate-whatif', { rawXml: pobXml('Hero'), ...request });
  assert.deepEqual(sent, toggles);
});

// ---------------------------------------------------------------- P2: blocking (Sol)

test('RC14 audit, Sol P2-01: a code of another character is not imported as yours, and a guided import keeps its target guide', async (t) => {
  const app = await startApp(t);
  const guide = { targetBuildInput: 'https://pobb.in/mage', targetBuildLabel: 'Mage guide' };
  await app.invoke('pob:save-build', savedBuild('Mage', { ...guide, level: 79 }));
  const pasted = await app.invoke('pob:parse-code', { code: pobCode('Mage'), characterName: 'Hero' });
  assert.deepEqual([pasted.ok, pasted.needsIdentityConfirmation, pasted.importedCharacterName], [false, true, 'Mage']);

  await app.pobBridge.startGuideSession('Hero');
  const items = '<Item id="1">Rarity: RARE\nNew Crown\nIron Crown\n+50 to maximum Life</Item>';
  app.clipboard.setText(pobCode('Mage', { items }));
  await app.waitFor(() => app.sentTo('overlay:pob-imported').length > 0, 'the copied build');
  app.pobBridge.stopGuideSession();
  const { build } = await app.invoke('pob:load-build', 'Mage');
  assert.deepEqual([build.level, build.targetBuildInput, build.targetBuildLabel], [80, guide.targetBuildInput, guide.targetBuildLabel]);
});

test('RC14 audit, Sol P2-01 in the window: the player decides where a foreign code goes, and a cleared build does not return by itself', async (t) => {
  const page = await win.openHero(t);
  const levelOf = async (name) => (await page.app.invoke('pob:load-build', name))?.build?.level;
  await page.click('build-paste-toggle-btn');
  await page.type('build-paste-input', win.pobCode({ name: 'Rival', level: 30 }));
  await page.click('build-paste-import-btn');
  assert.match(page.text('build-paste-identity'), /This code is for another character \(level 30 Stormweaver\), but your active character is Hero\. Nothing has been saved yet/);
  assert.equal(await levelOf('Hero'), 80);
  await page.click('build-paste-as-import-btn');
  assert.equal(await levelOf('Hero'), 80);
  assert.match(page.text('build-char-summary'), /Hero/, 'The active character stays on screen');
  await page.app.gameLogs(LOGIN, levelUp('Rival', 31));
  await page.app.waitFor(() => /Rival/.test(page.text('build-char-summary')), 'the build that was saved for Rival');
  assert.equal(await levelOf('Rival'), 30, 'The game log told whose build it was');
  await page.app.gameLogs(LOGIN, levelUp('Hero', 81));
  await page.app.waitFor(() => /Hero/.test(page.text('build-char-summary')), 'the build of Hero');

  // Another game log says nothing about who is playing. Both saved builds may belong to somebody else.
  const otherLog = path.join(page.app.dir, 'Other.txt');
  fs.writeFileSync(otherLog, logText(LOGIN));
  await page.app.invoke('overlay:save-client-config', { clientLogPath: otherLog });
  await page.app.waitFor(() => !page.visible('build-main-content'), 'the build to be put away');
  await page.click('.tab-btn[data-tab="ask"]');
  await page.click('.tab-btn[data-tab="build"]');
  assert.equal(page.visible('build-main-content'), false);
  await page.click('build-open-saved-btn');
  assert.equal(page.visible('build-main-content'), true, 'Only the player opens it again');
});

test('RC14 audit, Sol P2-02 in the window: a late Upgrade Shopper reply does not bring back the old target guide', async (t) => {
  const page = await win.openHero(t, { subTab: 'shopper' });
  const savedTarget = async () => (await page.app.invoke('pob:load-build', 'Hero')).build.targetBuildInput;
  const link = async (code) => { await page.type('build-target-input', code); await page.click('build-target-save-btn'); };
  const [oldGuide, newGuide] = [90, 95].map((level) => win.pobCode({ name: 'Guide', level }));
  await link(oldGuide);
  assert.equal(await savedTarget(), oldGuide);
  const replies = page.hold('POST /api/build/advise');

  await page.click('build-generate-btn');
  await link(newGuide);
  await replies[0].go();
  assert.equal(await savedTarget(), newGuide);
  assert.equal(page.el('build-target-input').value, newGuide);
  assert.match(page.text('build-sub-shopper'), /You changed your target guide after this plan was requested/);

  await page.click('build-generate-btn');
  await page.click('build-target-clear-btn');
  await replies[1].go();
  assert.equal(await savedTarget(), '');
});

test('RC14 audit, Sol P2-03 in the window: agent replies stay with their question, survive a restart and never go back to an older version', async (t) => {
  const storage = new Map();
  const shown = (page) => page.text('tab-build');
  let files;
  await t.test('while the app runs', async (t) => {
    const page = await win.openHero(t, { storage, settings: { aiMode: 'agent-inbox', goalTriageMode: 'api' }, builds: [win.savedBuild('Hero'), win.savedBuild('Rival')] });
    const { call } = await connectToHub(page.app);
    const play = async (name, level) => { await page.app.gameLogs(win.login(), win.levelUp(name, level)); await page.idle(); };
    const reply = async (id, answer) => {
      assert.equal((await call(`/api/agent/questions/${id}/answer`, { answer, agentName: 'Codex' })).status, 200);
      await page.app.sleep(20);
      await page.idle();
    };
    await page.click('.build-goal-quick-btn[data-goal="dying"]');
    const { body: { questions: [question] } } = await call('/api/agent/questions');
    assert.deepEqual([question.feature, question.characterName], ['goalTriage', 'Hero']);

    await play('Rival', 30);
    await reply(question.id, 'Raise your Fire Resistance.');
    assert.doesNotMatch(shown(page), /Raise your Fire/, 'Rival does not see the reply for Hero');
    const { body: before } = await call('/api/agent/questions');
    await play('Hero', 81);
    assert.match(shown(page), /Codex.*Raise your Fire Resistance\./);

    // The connection comes back, and brings a list from before the correction.
    const lists = page.hold('GET /api/agent/questions');
    page.evaluate("state.eventSource.dispatch('open')");
    await page.app.waitFor(() => lists.length, 'the list of answers to be requested');
    await reply(question.id, 'Corrected: raise your Cold Resistance.');
    await lists[0].answer(before);
    assert.match(shown(page), /Corrected: raise your Cold Resistance\./);
    assert.doesNotMatch(shown(page), /Raise your Fire/);

    // A reply that only mentions another question keeps its own place in the chat.
    const chat = (questionId, text) => page.app.invoke('pob:save-memory', { characterName: 'Hero', patch: { upsertLocalAgentMessage: { role: 'assistant', questionId, text } } });
    await chat('q_1', 'See also q_2.');
    const { chatMessages } = await chat('q_2', 'The second answer.');
    assert.deepEqual(chatMessages.filter((m) => m.role === 'assistant').map((m) => m.text), ['See also q_2.', 'The second answer.']);

    files = Object.fromEntries(fs.readdirSync(page.app.userData, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name !== 'overlay-config.json')
      .map((entry) => path.join(entry.parentPath, entry.name))
      .map((file) => [path.relative(page.app.userData, file), fs.readFileSync(file)]));
  });
  await t.test('after the next start', async (t) => {
    const page = await win.openHero(t, { storage, builds: [], files });
    assert.match(shown(page), /Codex.*Corrected: raise your Cold Resistance\./);
  });
});

test('RC14 audit, Sol P2-04: a question for an agent whose folder is gone goes to no other agent', async (t) => {
  const coach = path.join(isolated.root, 'coach-agent');
  const app = await startApp(t, { settings: { aiMode: 'agent-inbox', agentInboxDir: homeInbox(), agentSingleInbox: false, agentFeatureInboxes: { buildCoach: coach } } });
  fs.rmSync(coach, { recursive: true, force: true });
  fs.writeFileSync(coach, 'the drive is gone');
  const { status, body } = await app.call('/api/build/chat', { build: BUILD, question: 'Is this private?' });
  assert.deepEqual([status, body.code], [503, 'INBOX_UNAVAILABLE']);
  assert.deepEqual(questionsIn(homeInbox()), [], 'RC13 gave it to the agent of the main inbox');
});

test('RC14 audit, Sol P2-05: neither the diagnostic log nor a feedback draft names the player or their files', async (t) => {
  const app = await startApp(t, { config: { autoCharacter: { name: 'Zorblax', level: 80 } }, withAi: true });
  const secret = "Zorblax crashed on C:\\Users\\Jane van Dyke\\AppData\\Roaming\\x\\builds\\My Best Hero.json";
  app.send('overlay:log-action', { source: 'build', action: 'shop:start', detail: { character: 'Zorblax', note: secret } });
  const { text } = await app.invoke('overlay:get-diagnostic-log', { characterName: 'Zorblax' });
  assert.match(text, /shop:start/);

  app.net.ai = async () => ({ answer: 'Sorry.', appFeedback: { title: 'Crash', detail: secret, kind: 'bug' } });
  const { body } = await app.call('/api/build/chat', { build: { ...BUILD, characterName: 'Zorblax' }, question: 'It crashed' });
  assert.match(body.appFeedback.detail, /crashed on/);
  for (const shown of [text, JSON.stringify(body.appFeedback)]) assert.doesNotMatch(shown, /zorblax|jane|dyke|best hero/i);
});

test('RC14 audit, Sol P2-05 in the window: the opened GitHub draft names neither the player nor their files', async (t) => {
  const page = await win.openHero(t);
  await page.click('open-feedback-btn');
  await page.type('feedback-review-title-input', 'Hero cannot import');
  await page.type('feedback-review-body-input', 'Hero fails with C:\\Users\\Mary Ann Smith\\Documents\\Hero final.xml');
  await page.click('feedback-review-confirm-btn');
  const draft = new URL(page.app.opened.at(-1));
  assert.equal(draft.pathname, '/mistapitts/poe2-companion-public/issues/new');
  assert.match(draft.searchParams.get('title'), /cannot import/);
  assert.doesNotMatch([...draft.searchParams.values()].join('\n'), /Hero|Mary|Ann|Smith|final/);
});

test('RC14 audit, Sol P2-06 in the window: a transcription only reaches the question it was spoken for, and Send waits for it', async (t) => {
  const page = await win.openPage(t, { config: { jitSeen: { screenCapture: true, voiceDictation: true } } });
  await page.receive('overlay:open-ask', {});
  const transcriptions = page.hold('POST /api/transcribe');
  const speak = async () => {
    const already = transcriptions.length;
    await page.click('mic-btn');
    await page.advance(3000);
    page.recorders.at(-1).words = 'some sound';
    await page.click('ask-live-stop-btn');
    assert.equal(transcriptions.length, already + 1, 'the recording is being transcribed');
  };
  await speak();
  await page.receive('overlay:open-ask', { itemText: 'Rarity: Rare' });
  await transcriptions[0].answer({ ok: true, text: 'words for the first question' });
  assert.equal(page.el('ask-input').value, '');

  await speak();
  await page.click('ask-send-btn');
  assert.deepEqual(page.sent('POST /api/ask'), [], 'Send waits for the words');
  await transcriptions[1].answer({ ok: true, text: 'Is this ring good?' });
  assert.deepEqual(page.sent('POST /api/ask').map((question) => question.question), ['Is this ring good?']);
});

test('RC14 audit, Sol P2-08: a reward after a character switch is not credited to the old character', async (t) => {
  const app = await startApp(t, { clientLog: logText(LOGIN, enter('Clearfell'), levelUp('Hero', 12)) });
  // The log format without the date in front, which RC13 did not recognize as a boundary.
  const short = (lines) => lines.flat().map((l) => l.replace(/^.*?(?=\[(?:INFO|DEBUG) Client)/, ''));
  await app.gameLogs(short([LOGIN, enter('Hunting Grounds'), line(': You have received 2 Weapon Set Passive Skill Points.')]));
  const [reward] = app.sentTo('overlay:quest-progress');
  assert.deepEqual([reward.characterName, reward.unverifiedCharacter], ['', true]);
  const order = app.messages.map((m) => m.channel).filter((c) => /character-updated|zone-changed/.test(c)).slice(-2);
  assert.deepEqual(order, ['overlay:character-updated', 'overlay:zone-changed'], 'A reset that arrives last would clear the new zone');
});

test('RC14 audit, Sol P2-09: without a verified rate a budget is never converted', async (t) => {
  const app = await startApp(t, { withAi: true });
  app.net.ai = async () => ({ summary: 'Plan', recommendedOption: 'A', shoppingOptions: { A: { title: 'Ring', items: [{ slot: 'Ring 1', kind: 'Rare Blueprint', title: 'Ring', tradeCategory: 'accessory.ring' }] } } });
  for (const [budget, cap] of [['10 chaos', { option: 'chaos', max: 10 }], ['1 divine', { option: 'divine', max: 1 }]]) {
    app.net.requests.length = 0;
    assert.equal((await app.call('/api/build/advise', { build: BUILD, budget, league: `League of ${budget}` })).status, 200);
    assert.deepEqual(app.net.caps(), [cap], 'RC13 searched for up to 25 and 120 Exalted Orbs');
  }
});

test('RC14 audit, Sol P2-10: an item stored as CDATA and skills after a note with "<!--" survive the import', async (t) => {
  const app = await startApp(t);
  const items = '<Item id="1"><![CDATA[Rarity: RARE\nStorm Crown\nIron Crown\n--------\nItem Level: 70\n+50 to maximum Life]]></Item>';
  const notes = '<Notes><![CDATA[remember <!-- this ]]></Notes>';
  const { build } = await app.invoke('pob:parse-code', { code: pobCode('Hero', { items, notes }), characterName: 'Hero' });
  assert.deepEqual([build.equipped.Helmet.name, build.equipped.Helmet.baseType, build.equipped.Helmet.mods.at(-1)], ['Storm Crown', 'Iron Crown', '+50 to maximum Life']);
  assert.deepEqual(build.skills.map((s) => s.activeSkill.name), ['Spark']);
});

test('RC14 audit, Sol P2-11: a cancelled Upgrade Shopper never reaches the paid AI', async (t) => {
  const app = await startApp(t, { withAi: true });
  let answerPrices;
  app.net.prices = () => new Promise((_resolve, reject) => { answerPrices = () => reject(new Error('official exchange history is down')); });
  const request = http.request({ host: '127.0.0.1', port: app.port, path: '/api/build/advise', method: 'POST', headers: app.headers });
  request.on('error', () => {});
  request.end(JSON.stringify({ build: BUILD, budget: '5 div' }));
  await app.waitFor(() => answerPrices, 'the exchange rates to be requested');
  request.destroy(); // what the window does when the character changes
  await app.sleep(100);
  answerPrices();
  await app.sleep(150);
  assert.equal(app.net.paid(), 0);
  assert.deepEqual(app.net.caps(), []);
});

test('RC14 audit, Sol P2-11 in the window: changing the character stops the Upgrade Shopper before it reaches the paid AI', async (t) => {
  const net = fakeInternet(t);
  let answerPrices;
  net.prices = () => new Promise((_resolve, reject) => { answerPrices = () => reject(new Error('official exchange history is down')); });
  const page = await win.openHero(t, { subTab: 'shopper', settings: win.WITH_AI, ai: [{ summary: 'A plan' }], builds: [win.savedBuild('Hero'), win.savedBuild('Rival')] });
  page.el('build-generate-btn').click();
  await page.app.waitFor(() => answerPrices, 'the exchange rates to be requested');
  await page.app.gameLogs(win.login(), win.levelUp('Rival', 30));
  await page.idle();
  assert.match(page.text('build-char-summary'), /Rival/);
  answerPrices();
  await page.app.sleep(150);
  assert.deepEqual(page.prompts, []);
  assert.deepEqual(net.caps(), []);
});

test('RC14 audit, Sol P2-12: a release is not published before it is checked, and a .zip without its app files is refused', { skip: fNoSevenZip }, async (t) => {
  assert.match(fPkg.scripts['dist:win'], /electron-builder [^&]*--publish never && node scripts\/verify-dist-signatures\.js/);
  const release = await fBuildRelease(t);
  await fVerify(release, { finalize: true });
  const aliases = Object.keys(require('../scripts/verify-dist-signatures').DOWNLOAD_ALIASES);
  for (const alias of aliases) assert.ok(fs.existsSync(path.join(release.dist, alias)), alias);

  // Both programs are still there and signed, which is all RC13 looked at.
  const incomplete = path.join(release.root, 'incomplete');
  fs.cpSync(release.unpacked, incomplete, { recursive: true });
  for (const file of ['app.asar', 'elevate.exe']) fs.rmSync(path.join(incomplete, 'resources', file)); // elevate.exe is never in the .zip
  fPackZip(release, incomplete);
  await assert.rejects(fVerify(release, { finalize: true }), /app\.asar/);
});

test('RC14 audit, Sol P2-13: no test can reach the player\'s own inbox, and the boundary check reads the real result', async () => {
  assert.equal(path.dirname(isolated.home), isolated.root);
  assert.ok(homeInbox().startsWith(isolated.home));
  for (const file of fs.readdirSync(__dirname).filter((f) => f.endsWith('.test.js'))) {
    assert.match(fs.readFileSync(path.join(__dirname, file), 'utf8'), /require\('\.\/helpers\/isolated-env'\)/, file);
  }
  assert.match(fPkg.scripts.test, /^node scripts\/provision-electron\.js && node --require \.\/tests\/helpers\/isolated-env\.js --test /);

  const { scanClientLogForVerisium } = require('../overlay/verisium-tracker');
  const log = path.join(isolated.root, 'boundary.txt');
  const inscription = line("Farrow: These inscriptions... I've never laid eyes on them before.");
  fs.writeFileSync(log, logText(levelUp('Hero', 12), LOGIN, enter('The Grim Tangle'), inscription, levelUp('Alt', 9)));
  assert.deepEqual((await scanClientLogForVerisium(log, { characterName: 'Hero' })).detected, {});
  assert.deepEqual(Object.keys((await scanClientLogForVerisium(log, { characterName: 'Alt' })).detected), ['v_a1_grim_tangle']);
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, 'v1327-rc13-audit-fixes.test.js'), 'utf8'), /scan\.progress/);
});

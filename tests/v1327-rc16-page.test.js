'use strict';

// AI Setup, Settings, the Starter Guide, the pause warning and small parts of the window in the real page, with the real
// main process and hub behind it. Ask AI, the guides and prices are tested in the v1327-rc16-window files.

const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/isolated-env');

const { WITH_AI, enter, httpStatus, levelUp, login, logText, openHero, openPage, pobCode, savedBuild } = require('./helpers/renderer-page');

const tab = (page, name) => page.click(`.tab-btn[data-tab="${name}"]`);
const open = (page, name) => page.receive('overlay:open-drawer', { tab: name });
const titles = (page) => page.toasts.map(([title]) => title);
const lastToast = (page) => page.toasts.at(-1)?.join(': ') || '';

// ------------------------------------------------------------------------------------------------------------
// AI Setup
// ------------------------------------------------------------------------------------------------------------
const hubAnswer = (page, route) => page.evaluate(`localFetch(${JSON.stringify(route)})`).then((answer) => structuredClone(answer));
const savedSettings = async (page) => (await hubAnswer(page, '/api/settings')).settings;
const MODELS = ['big-model', 'cheap-model', 'cheap-model-2'].map((id) => ({ id, label: id }));
const chosen = (page, id) => page.el(id).value;

async function openAiSetup(t, options = {}) {
  const page = await openPage(t, { answers: { 'POST /api/providers/models': { ok: true, models: MODELS }, ...options.answers }, ...options.page });
  await open(page, 'aiSetup');
  return page;
}

test('RC16 an answer that was asked for before a change does not show the old AI mode again', async (t) => {
  const page = await openAiSetup(t);
  const older = await hubAnswer(page, '/api/settings');
  const reading = page.hold('GET /api/settings');
  await tab(page, 'kb');
  await tab(page, 'aiSetup');
  await page.click('ai-mode-api');
  await reading[0].answer(older);
  assert.equal((await reading.stop(), await savedSettings(page)).aiMode, 'api');
  assert.match(page.text('ai-mode-badge'), /Direct API Key/, 'RC15 showed the free Local Agent mode while questions went to the paid provider');
  assert.doesNotMatch(page.text('active-provider-pill'), /Local Agent/);
  assert.equal(page.visible('ai-direct-panel'), true);
});

test('RC16 of two answers about the settings the newer one counts, whatever comes first', async (t) => {
  const page = await openAiSetup(t, { page: { settings: WITH_AI } });
  const api = await hubAnswer(page, '/api/settings');
  const reading = page.hold('GET /api/settings');
  await tab(page, 'kb');
  await tab(page, 'aiSetup');
  await tab(page, 'kb');
  await tab(page, 'aiSetup');
  await reading[1].answer(api);
  await reading[0].answer({ ...api, settings: { ...api.settings, aiMode: 'agent-inbox' } });
  assert.match(page.text('ai-mode-badge'), /Direct API Key/);
});

test('RC16 the chosen AI platform and a typed key stay while the player fetches the key in the browser', async (t) => {
  const page = await openAiSetup(t, { page: { settings: { aiMode: 'api', aiProvider: 'gemini' } } });
  await page.choose('ai-provider-select', 'openai');
  await page.click('ai-get-key-btn');
  await page.click('close-btn');
  await open(page, 'aiSetup');
  assert.equal(chosen(page, 'ai-provider-select'), 'openai', 'RC15 went back to Google Gemini');
  await page.type('ai-api-key-input', 'fake-key-of-the-player');
  await tab(page, 'kb');
  await tab(page, 'aiSetup');
  assert.equal(chosen(page, 'ai-api-key-input'), 'fake-key-of-the-player');
  assert.match(page.text('ai-direct-panel-unsaved'), /unsaved changes/);
  await page.click('ai-save-btn');
  const saved = await savedSettings(page);
  assert.deepEqual([saved.aiProvider, saved.keyStatus.openai.hasKey, saved.keyStatus.gemini.hasKey], ['openai', true, false]);
  assert.match(page.text('ai-setup-status'), /Saved! Active AI: openai/);
  assert.deepEqual([page.visible('ai-direct-panel-unsaved'), chosen(page, 'ai-api-key-input')], [false, '']);
});

test('RC16 a key that was typed for one AI platform is never used for another one', async (t) => {
  const page = await openAiSetup(t, { page: { settings: { aiMode: 'api', aiProvider: 'gemini' } } });
  await page.choose('ai-provider-select', 'openai');
  await page.type('ai-api-key-input', 'fake-key-of-the-player');
  await page.choose('ai-provider-select', 'anthropic');
  assert.equal(chosen(page, 'ai-api-key-input'), '');
  await page.click('ai-save-btn');
  const { keyStatus } = await savedSettings(page);
  assert.deepEqual([keyStatus.openai.hasKey, keyStatus.anthropic.hasKey], [false, false]);
});

test('RC16 the model filter shortens the list and never picks another model', async (t) => {
  const page = await openAiSetup(t, { page: { settings: { ...WITH_AI, aiModel: 'big-model' } } });
  await page.type('ai-model-filter', 'cheap');
  await page.choose('ai-model-select', 'cheap-model');
  await page.type('ai-model-filter', '');
  assert.equal(chosen(page, 'ai-model-select'), 'cheap-model', 'RC15 went back to the saved model');
  await page.type('ai-model-filter', 'big');
  assert.equal(chosen(page, 'ai-model-select'), 'cheap-model');
  await page.click('ai-save-btn');
  assert.equal((await savedSettings(page)).aiModel, 'cheap-model');
  await page.type('ai-model-filter', 'model-2');
  assert.deepEqual([chosen(page, 'ai-model-select'), page.visible('ai-direct-panel-unsaved')], ['cheap-model', false], 'A filter is no change');
});

test('RC16 saving AI Setup sends what the player changed, and nothing that only the form still shows', async (t) => {
  const page = await openAiSetup(t, { page: { settings: { ...WITH_AI, aiModel: 'big-model' } } });
  // Another window of the same settings: Quick Goal Help is switched in the Build tab, the effort by the player's agent.
  await page.evaluate("localFetch('/api/settings', { method: 'POST', body: JSON.stringify({ goalTriageMode: 'api', aiDefaultEffort: 'low' }) })");
  await page.choose('ai-model-select', 'cheap-model');
  await page.click('ai-save-btn');
  const saved = await savedSettings(page);
  assert.deepEqual([saved.aiModel, saved.goalTriageMode, saved.aiDefaultEffort], ['cheap-model', 'api', 'low']);
  assert.deepEqual([chosen(page, 'ai-goal-triage-mode'), chosen(page, 'ai-default-effort')], ['api', 'low']);
});

test('RC16 Discard Changes brings the saved AI settings back', async (t) => {
  const page = await openAiSetup(t, { page: { settings: { ...WITH_AI, aiModel: 'big-model' } } });
  await page.choose('ai-provider-select', 'openai');
  await page.type('ai-api-key-input', 'fake-key-of-the-player');
  await page.click('[data-discard="ai-direct-panel"]');
  assert.deepEqual([chosen(page, 'ai-provider-select'), chosen(page, 'ai-api-key-input'), chosen(page, 'ai-model-select')], ['openrouter', '', 'big-model']);
  assert.equal(page.visible('ai-direct-panel-unsaved'), false);
});

const FOLDER_LOST = [{ feature: 'askAi', message: 'The inbox folder cannot be used right now.' }];

test('RC16 Copy Setup Prompt names the folders that are in use at that moment', async (t) => {
  const page = await openAiSetup(t);
  const now = await hubAnswer(page, '/api/agent/instructions');
  const recovered = { ...now, questionsDir: 'X:\\Inbox\\questions', answersDir: 'X:\\Inbox\\answers', inboxDir: 'X:\\Inbox' };
  page.answer('GET /api/agent/instructions', recovered);
  await page.click('agent-copy-prompt-btn');
  const copied = page.sent('overlay:copy-clipboard').at(-1);
  assert.match(copied, /X:\\Inbox\\questions/, 'RC15 copied the folder it had heard of first');
  assert.match(copied, /X:\\Inbox\\answers/);

  page.answer('GET /api/agent/instructions', httpStatus(500, { error: 'The inbox folder cannot be read.' }));
  await page.click('agent-copy-prompt-btn');
  assert.deepEqual(page.toasts.at(-1), ['Nothing Copied', 'The inbox folder cannot be read.']);
  assert.equal(page.sent('overlay:copy-clipboard').at(-1), copied);
});

test('RC16 a problem with the agent inbox is named at the start and gone from AI Setup once it is solved', async (t) => {
  let warnings = FOLDER_LOST;
  const page = await openPage(t, { answers: { 'GET /api/settings': async (_body, real) => ({ ...JSON.parse((await real()).body), agentInboxWarnings: warnings }) } });
  assert.deepEqual(page.toasts[0], ['Agent Inbox Problem', FOLDER_LOST[0].message]);
  await open(page, 'aiSetup');
  assert.equal(page.text('agent-inbox-warnings'), FOLDER_LOST[0].message);
  warnings = [];
  await tab(page, 'kb');
  await tab(page, 'aiSetup');
  assert.equal(page.visible('agent-inbox-warnings'), false);
});

test('RC16 folders are saved without replacing settings the page could not read', async (t) => {
  const folders = { agentSingleInbox: false, agentAnswersDir: '', agentFeatureInboxes: { buildCoach: 'C:\\Agents\\Coach' } };
  const page = await openPage(t, { settings: folders, answers: { 'GET /api/settings': httpStatus(503, { error: 'The app is still starting.' }) } });
  await open(page, 'aiSetup');
  assert.equal(page.text('agent-status-line'), 'Could not load AI setup: The app is still starting.', 'RC15 put this where the player could not see it');
  page.answer('GET /api/settings', (_body, real) => real());
  await page.type('agent-answers-dir', 'C:\\Agents\\Answers');
  await page.click('agent-save-paths-btn');
  const saved = await savedSettings(page);
  assert.deepEqual([saved.agentAnswersDir, saved.agentSingleInbox, saved.agentFeatureInboxes.buildCoach], ['C:\\Agents\\Answers', false, 'C:\\Agents\\Coach'], 'RC15 saved the empty form');
  assert.match(page.text('agent-status-line'), /Watching default \+ per-feature/);
  assert.deepEqual([page.el('agent-single-inbox-chk').checked, chosen(page, 'agent-feat-buildCoach')], [false, 'C:\\Agents\\Coach']);
});

test('RC16 AI Setup shows what is saved once it can be read, and the error is gone', async (t) => {
  const page = await openPage(t, { settings: WITH_AI, answers: { 'GET /api/settings': httpStatus(503, { error: 'The app is still starting.' }) } });
  await open(page, 'aiSetup');
  page.answer('GET /api/settings', (_body, real) => real());
  await tab(page, 'kb');
  await tab(page, 'aiSetup');
  assert.deepEqual([chosen(page, 'ai-provider-select'), page.visible('ai-setup-status')], ['openrouter', false]);
});

test('RC16 the Model Council offers the Grok models that xAI has now', async (t) => {
  const page = await openAiSetup(t, { page: { settings: WITH_AI } });
  page.el('ai-council-settings-details').open = true;
  await page.choose('ai-council-slot-0-provider', 'xai');
  const offered = page.el('ai-council-slot-0-model').options.map((option) => option.value);
  assert.deepEqual(['grok-4.3', 'grok-4.7', 'grok-4'].map((id) => offered.includes(id)), [true, true, false]);
});

// ------------------------------------------------------------------------------------------------------------
// Settings
// ------------------------------------------------------------------------------------------------------------
const save = (page) => page.click('save-client-settings-btn');
const pick = (object, ...names) => Object.fromEntries(names.map((name) => [name, object[name]]));
const CHROME = { browsers: [{ id: 'chrome', name: 'Google Chrome', supportsAppPopup: true }] };
const REPLIES = [{ label: '1 min', template: '@{sender} 1 min!' }];

async function openSettings(t, config = {}, answers = {}) {
  const page = await openPage(t, { config, answers: { 'overlay:get-trade-browsers': CHROME, ...answers } });
  await open(page, 'settings');
  return page;
}

test('RC16 Settings can be saved while the app is still looking for browsers', async (t) => {
  const shown = ['autoPauseOnOpen', 'skipPauseInTown', 'pauseKey', 'onlyShowInPoe2', 'voiceTldrEnabled', 'autoCheckUpdatesAndGuides', 'tradeBrowser', 'pobLabAutoMode', 'zoneGuideOptions', 'whisperOptions', 'hotkeys'];
  const page = await openPage(t, { config: { autoPauseOnOpen: true, pauseKey: 'p', voiceTldrEnabled: true, tradeBrowser: 'chrome', pobLabAutoMode: 'periodic' } });
  await page.evaluate("poe2Overlay.saveClientConfig({ zoneGuideOptions: { leftWallMigrated: true } })");
  const before = pick(page.app.readConfig(), ...shown);
  const looking = page.hold('overlay:get-trade-browsers');
  await open(page, 'settings');
  await save(page);
  assert.deepEqual(pick(page.app.readConfig(), ...shown), before, 'RC15 switched off Auto-Pause, the guide and the whisper bar');
  assert.deepEqual([page.el('set-auto-pause').checked, chosen(page, 'set-trade-browser')], [true, 'chrome']);
  await looking[0].answer(CHROME);
  assert.deepEqual([chosen(page, 'set-trade-browser'), page.el('set-trade-browser').options.at(-1).textContent], ['chrome', 'Google Chrome (Floating Popup)']);
});

test('RC16 what the player changes in Settings stays until it is saved or discarded', async (t) => {
  const page = await openSettings(t, { autoPauseOnOpen: true, buildCard: 'Spark', tradeBrowser: 'chrome', whisperOptions: { enabled: true, replies: REPLIES } });
  const label = () => page.all('.wr-label')[0];
  const form = () => [chosen(page, 'set-build-card'), page.el('set-auto-pause').checked, chosen(page, 'set-trade-browser'), label().value];
  assert.equal(page.visible('settings-form-unsaved'), false);
  await page.type('set-build-card', 'Spark with Archmage');
  await page.click('set-auto-pause');
  await page.choose('set-trade-browser', 'in-overlay');
  await page.type(label(), '2 min');
  const edited = ['Spark with Archmage', false, 'in-overlay', '2 min'];

  await page.click('test-whisper-btn');
  assert.match(page.text('widget-whisperBar'), /2 min/, 'The preview shows the buttons as they are now');
  await open(page, 'settings');
  assert.deepEqual(form(), edited, 'RC15 lost them through the test button of the same form');
  await tab(page, 'kb');
  await tab(page, 'settings');
  await page.receive('overlay:client-config-updated', page.app.readConfig());
  assert.deepEqual(form(), edited);
  assert.match(page.text('settings-form-unsaved'), /unsaved changes/);

  await page.click('[data-discard="settings-form"]');
  assert.deepEqual([form(), page.visible('settings-form-unsaved')], [['Spark', true, 'chrome', '1 min'], false]);
  await page.type(label(), '3 min');
  await save(page);
  assert.deepEqual(page.app.readConfig().whisperOptions.replies, [{ label: '3 min', template: '@{sender} 1 min!' }]);
  assert.equal(page.visible('settings-form-unsaved'), false);
});

test('RC16 saving Settings keeps what was changed elsewhere since the form was opened', async (t) => {
  const page = await openSettings(t, { autoStartWithPoe2: false, onlyShowInPoe2: true });
  await page.type('set-build-card', 'Spark');
  // The Starter Guide and the tray menu change settings, too.
  await page.app.invoke('overlay:save-client-config', { autoStartWithPoe2: true, onlyShowInPoe2: false });
  await page.receive('overlay:client-config-updated', page.app.readConfig());
  await save(page);
  assert.deepEqual(pick(page.app.readConfig(), 'buildCard', 'autoStartWithPoe2', 'onlyShowInPoe2'), { buildCard: 'Spark', autoStartWithPoe2: true, onlyShowInPoe2: false });
});

test('RC16 Settings that could not be saved are still there, and marked as unsaved', async (t) => {
  const page = await openSettings(t, { buildCard: 'Spark' });
  page.answer('overlay:save-client-config', () => { throw new Error('The disk is full.'); });
  await page.type('set-build-card', 'Fireball');
  await save(page);
  assert.match(lastToast(page), /Settings Not Saved: .*The disk is full\./);
  assert.deepEqual([chosen(page, 'set-build-card'), page.visible('settings-form-unsaved')], ['Fireball', true]);
});

test('RC16 the Lab mode comes back when Slim Mode is switched off', async (t) => {
  const page = await openSettings(t, { pobLabAutoMode: 'periodic' });
  await page.click('set-slim-mode');
  assert.deepEqual([chosen(page, 'set-pob-lab-mode'), page.el('set-pob-lab-mode').disabled], ['manual', true]);
  await save(page);
  assert.deepEqual(pick(page.app.readConfig(), 'slimMode', 'pobLabAutoMode'), { slimMode: true, pobLabAutoMode: 'manual' });
  await tab(page, 'kb');
  await tab(page, 'settings');
  await page.click('set-slim-mode');
  assert.deepEqual([chosen(page, 'set-pob-lab-mode'), page.el('set-pob-lab-mode').disabled], ['periodic', false], 'RC15 left it on Manual only');
  await save(page);
  assert.deepEqual(pick(page.app.readConfig(), 'slimMode', 'pobLabAutoMode'), { slimMode: false, pobLabAutoMode: 'periodic' });
});

test('RC16 only a league the player typed is saved as the player\'s league', async (t) => {
  const page = await openSettings(t);
  await page.type('set-build-card', 'Spark');
  await save(page);
  assert.deepEqual(page.sent('POST /api/settings'), [], 'RC15 stored the default league of this version for good');
  await page.type('set-poe2-league', 'Standard');
  await save(page);
  assert.deepEqual(page.sent('POST /api/settings'), [{ poe2League: 'Standard' }]);
  page.answer('POST /api/settings', httpStatus(503, { error: 'The app is still starting.' }));
  await page.type('set-poe2-league', 'Hardcore');
  await save(page);
  assert.match(lastToast(page), /League Warning.*The app is still starting\./);
  assert.deepEqual([chosen(page, 'set-poe2-league'), page.visible('settings-form-unsaved')], ['Hardcore', true]);
});

const USUAL_KEYS = { itemAsk: 'Alt+Q', screenAsk: 'Alt+S', bothAsk: 'Alt+A', priceCheck: 'CommandOrControl+D', drawer: 'Alt+H', connectedZones: 'Alt+C', toggleZoneMinimize: 'Alt+Z', editHud: 'Alt+L' };
const WASD_KEYS = { ...USUAL_KEYS, itemAsk: 'F9', screenAsk: 'F10', bothAsk: 'F11', priceCheck: 'F2' };
/** The keys as the main process works them out: `keys` for a player who moves with WASD, `own` those the player chose. */
function keysFromMain({ keys = USUAL_KEYS, own = {}, problems = [] } = {}) {
  const main = { keys, own: { ...own }, problems };
  main.complete = (cfg) => {
    main.saved = cfg;
    const works = { ...main.keys, ...main.own };
    return {
      ...cfg,
      hotkeys: { ...cfg.hotkeys, ...main.own, priceCheck: works.priceCheck },
      askHotkeysCustomized: { itemAsk: 'itemAsk' in main.own, screenAsk: 'screenAsk' in main.own, bothAsk: 'bothAsk' in main.own },
      priceCheckHotkeyCustomized: 'priceCheck' in main.own,
      poe2WasdDetected: main.keys !== USUAL_KEYS,
      effectivePriceCheckHotkey: works.priceCheck,
      effectivePriceCheckHotkeyDisplay: works.priceCheck.replace('CommandOrControl', 'Ctrl'),
      effectiveHotkeys: works,
      effectiveHotkeyDisplays: Object.fromEntries(Object.entries(works).map(([action, key]) => [action, key.replace('CommandOrControl', 'Ctrl')])),
      hotkeyErrors: main.problems,
    };
  };
  main.answers = {
    'overlay:get-client-config': async (_body, real) => main.complete(await real()),
    'overlay:save-client-config': async ({ hotkeys, ...patch }, real) => {
      if (!hotkeys) return main.complete(await real());
      // The main process behind this one would send its own keys.
      for (const [action, key] of Object.entries(hotkeys)) {
        if (key) main.own[action] = key; else delete main.own[action];
      }
      return main.complete({ ...main.saved, ...patch });
    },
  };
  return main;
}

test('RC16 a player who moves with WASD reads the keys that work, and is told once which ones changed', async (t) => {
  const main = keysFromMain({ keys: WASD_KEYS });
  const page = await openPage(t, { config: { wasdAutoSwitchedNoticePending: true }, answers: main.answers });
  assert.equal(titles(page).includes('Other Keys Because of WASD Movement'), false, 'It waits until a window is open');
  await open(page, 'ask');
  assert.deepEqual(page.toasts.at(-1), ['Other Keys Because of WASD Movement', 'The usual ones would get in your way. From now on: Price Check F2, Ask Item F9, Ask Screen F10, Ask Both F11. You can change them in Settings.']);
  assert.equal(page.app.readConfig().wasdAutoSwitchedNoticePending, false);
  assert.match(page.text('tab-ask'), /F9/);
  assert.doesNotMatch(page.text('tab-ask'), /Alt\+[QSA]\b/, 'RC15 named keys that move the character');
  await tab(page, 'settings');
  assert.equal(page.el('set-item-ask-hotkey').options[0].textContent, 'Automatic (F9)');
  assert.match(page.text('set-price-check-wasd-hint'), /F2 instead of Ctrl\+D because of WASD movement/);
  await tab(page, 'ask');
  assert.equal(titles(page).filter((title) => /WASD/.test(title)).length, 1);
});

test('RC16 the WASD notice leaves out the keys the player chose', async (t) => {
  const main = keysFromMain({ keys: { ...WASD_KEYS, priceCheck: USUAL_KEYS.priceCheck }, own: { screenAsk: 'Alt+G' } });
  const page = await openPage(t, { config: { wasdAutoSwitchedNoticePending: true }, answers: main.answers });
  await open(page, 'ask');
  assert.match(lastToast(page), /From now on: Ask Item F9, Ask Both F11\. You can/);
});

test('RC16 Settings sends a hotkey only when the player changed it', async (t) => {
  const main = keysFromMain({ keys: WASD_KEYS });
  const page = await openSettings(t, {}, main.answers);
  const sent = () => page.sent('overlay:save-client-config').at(-1);
  await page.type('set-build-card', 'Spark');
  await save(page);
  assert.equal('hotkeys' in sent(), false, 'The main process takes every key it gets for one the player chose');
  assert.equal('priceCheckHotkeyCustomized' in sent(), false);
  await page.choose('set-item-ask-hotkey', 'Alt+G');
  await save(page);
  assert.deepEqual(sent().hotkeys, { itemAsk: 'Alt+G' });
  await tab(page, 'ask');
  assert.match(page.text('tab-ask'), /Alt\+G/);
  await tab(page, 'settings');
  assert.deepEqual([chosen(page, 'set-item-ask-hotkey'), page.el('set-item-ask-hotkey').options[0].textContent], ['Alt+G', 'Automatic']);
  await page.choose('set-item-ask-hotkey', '');
  await page.choose('set-price-check-hotkey', 'F4');
  await save(page);
  assert.deepEqual([sent().hotkeys, sent().priceCheckHotkeyCustomized], [{ itemAsk: '', priceCheck: 'F4' }, true]);
  assert.match(page.text('set-price-check-wasd-hint'), /You chose this key yourself, so it does not change on its own\./, 'RC15 still promised an automatic change to F2');
  assert.equal(page.el('set-item-ask-hotkey').options[0].textContent, 'Automatic (F9)');
});

test('RC16 a hotkey that does not work is named in Settings until it works again', async (t) => {
  const problem = 'Alt+Q is already used by another program, so Ask Item does not work.';
  const main = keysFromMain({ problems: [problem] });
  const page = await openSettings(t, {}, main.answers);
  assert.equal(page.text('hotkey-problems'), problem);
  await page.receive('overlay:hotkey-errors', [problem]);
  assert.deepEqual(page.toasts.at(-1), ['⚠ Hotkey Problem', problem]);
  await save(page);
  assert.match(lastToast(page), /Settings Saved!: There is a problem with a hotkey/);
  main.problems = [];
  await page.receive('overlay:hotkey-errors', []);
  assert.deepEqual([page.visible('hotkey-problems'), page.text('toast-stack').includes(problem)], [false, false]);
  await save(page);
  assert.match(lastToast(page), /All preferences & hotkeys updated/);
});

// ------------------------------------------------------------------------------------------------------------
// The pause warning
// ------------------------------------------------------------------------------------------------------------
const warning = (page) => page.text('not-paused-warning-banner');
const NOT_PAUSED = { gamePaused: false, inSafeZone: false, pauseReason: 'toggle-failed' };
const PLAIN_WARNING = /^⚠️ WARNING: GAME NOT PAUSED! — Press Esc in PoE 2 if you are in a combat zone!/;

test('RC16 the pause warning belongs to the latest opening of the window', async (t) => {
  const page = await openPage(t);
  for (const [channel, more] of [['overlay:open-ask', {}], ['overlay:open-price-check', {}], ['overlay:open-drawer', { tab: 'ask' }]]) {
    await page.receive(channel, { ...more, gamePaused: true, inSafeZone: false, pauseReason: 'toggled' });
    assert.equal(warning(page), '', channel);
    // The player went on playing with the window open, and presses the key again.
    await page.receive(channel, { ...more, ...NOT_PAUSED });
    assert.match(warning(page), PLAIN_WARNING, channel);
    await page.click('close-btn');
    // The tray menu opens the window without a word about the game.
    await open(page, 'ask');
    assert.equal(warning(page), '', `RC15 showed the old warning again (${channel})`);
  }
});

test('RC16 the pause warning says why the game goes on, and what to do about it', async (t) => {
  const page = await openPage(t);
  const says = {
    'needs-screenshot-consent': /Auto-Pause has to look at the game window first, to see whether the game is already paused\. Allow that here, and press Esc/,
    'panel-open': /A game panel such as your inventory or stash is open, and the pause key would only close it\. Press Esc in PoE 2 until its pause menu opens!/,
    'non-english-client': /Auto-Pause can only read the English game\. Press Esc in PoE 2 yourself/,
    'ocr-uncertain': /PAUSE NOT CONFIRMED/,
    'auto-pause-off': PLAIN_WARNING,
  };
  for (const [pauseReason, text] of Object.entries(says)) {
    await page.receive('overlay:open-ask', { ...NOT_PAUSED, pauseReason });
    assert.match(warning(page), text, pauseReason);
    assert.equal(page.visible('allow-screen-capture-btn'), pauseReason === 'needs-screenshot-consent', pauseReason);
    await page.receive('overlay:open-ask', { ...NOT_PAUSED, inSafeZone: true, pauseReason });
    assert.equal(warning(page), '', 'Nothing happens to a character in town');
  }
});

test('RC16 Auto-Pause can be allowed from the warning', async (t) => {
  const page = await openPage(t, { config: { jitSeen: {} } });
  const answers = [{ ok: false }, { ok: false, error: 'The notice could not be shown.' }, { ok: true }];
  page.evaluate('poe2Overlay').allowScreenCapture = async () => answers.shift();
  await page.receive('overlay:open-ask', { ...NOT_PAUSED, pauseReason: 'needs-screenshot-consent' });
  const before = warning(page);
  await page.click('allow-screen-capture-btn');
  assert.deepEqual([warning(page), page.toasts], [before, []], 'The player said no');
  await page.click('allow-screen-capture-btn');
  assert.deepEqual([warning(page), page.toasts], [before, [['Auto-Pause Is Not Allowed Yet', 'The notice could not be shown.']]]);
  await page.click('allow-screen-capture-btn');
  assert.match(warning(page), /Auto-Pause works from the next time you open this window\. For now, press Esc in PoE 2/);
  assert.equal(page.visible('allow-screen-capture-btn'), false);
});

test('RC16 a window that was opened in town warns as soon as the character is outside', async (t) => {
  const page = await openPage(t);
  const enterZone = (zone, inSafeZone) => page.receive('overlay:zone-changed', { zone, initial: false, ...(inSafeZone === undefined ? {} : { inSafeZone }) });
  await page.receive('overlay:open-ask', { gamePaused: false, inSafeZone: true, pauseReason: 'safe-town' });
  assert.equal(warning(page), '');
  await enterZone('Clearfell');
  assert.equal(warning(page), '', 'Nobody said yet whether it is safe there');
  await enterZone('Clearfell', false);
  assert.match(warning(page), PLAIN_WARNING, 'RC15 kept quiet');
  await enterZone('Clearfell Encampment', true);
  assert.equal(warning(page), '');
  await enterZone('Clearfell', false);
  await page.click('not-paused-dismiss-btn');
  await enterZone('Mud Burrow', false);
  assert.equal(warning(page), '', 'The player has read it');

  await page.receive('overlay:open-ask', { gamePaused: true, inSafeZone: true, pauseReason: 'toggled' });
  await enterZone('Clearfell', false);
  assert.equal(warning(page), '', 'That game is paused');
  await page.click('close-btn');
  await enterZone('Clearfell Encampment', true);
  await enterZone('Clearfell', false);
  await open(page, 'ask');
  assert.equal(warning(page), '');
});

test('RC16 a player with a game in another language reads why no item arrives', async (t) => {
  const page = await openPage(t);
  const reason = 'PoE2 Companion can only read the English game. Switch the language in the options of Path of Exile 2 to English to check items.';
  await page.receive('overlay:open-price-check', { copyStatus: 'non-english-client', fromHotkey: true });
  assert.deepEqual(page.toasts.at(-1), ['Item Copy Failed', reason]);
  await page.receive('overlay:open-ask', { copyStatus: 'non-english-client' });
  assert.deepEqual(page.toasts.at(-1), ['Item not captured', reason]);
});

// ------------------------------------------------------------------------------------------------------------
// The Starter Guide
// ------------------------------------------------------------------------------------------------------------
/** A new player, who has the guide open. */
async function openGuide(t, { config = {}, ...options } = {}) {
  const page = await openPage(t, { config: { hasSeenTutorial: false, ...config }, ...options });
  await page.receive('overlay:open-tutorial');
  assert.equal(page.text('tut-page-label'), '1 / 5');
  return page;
}
const hasMouse = (page) => page.sent('overlay:set-interactive').at(-1);
const isGuideSeen = (page) => page.app.readConfig().hasSeenTutorial;
const RING = 'Item Class: Rings\nRarity: Rare\nDoom Loop\nGold Ring\n--------\nItem Level: 80\n--------\n+80 to maximum Life';

test('RC16 a hotkey during the Starter Guide opens a window that works', async (t) => {
  const page = await openGuide(t);
  await page.receive('overlay:open-price-check', { itemText: RING, fromHotkey: true });
  assert.deepEqual([page.visible('tutorial-shell'), page.visible('modal-shell'), hasMouse(page)], [false, true, true], 'RC15 let every click through to the game');
  assert.deepEqual(page.toasts.at(-1), ['Starter Guide Closed', 'Open it again with the ? Guide button in the main window.']);
  assert.equal(isGuideSeen(page), false, 'It comes back at the next start');
  await page.click('close-btn');
  assert.equal(hasMouse(page), false);

  await page.receive('overlay:open-tutorial');
  await page.receive('overlay:toggle-hud-edit');
  assert.deepEqual([page.visible('tutorial-shell'), page.visible('hud-edit-bar'), hasMouse(page)], [false, true, true]);
});

test('RC16 the Starter Guide counts as read on its last page, or when the player closes it', async (t) => {
  const page = await openGuide(t);
  for (let i = 0; i < 4; i += 1) await page.click('tut-next-btn');
  assert.equal(page.text('tut-page-label'), '5 / 5');
  const shown = page.toasts.length;
  await page.receive('overlay:open-ask', {});
  assert.deepEqual([isGuideSeen(page), page.toasts.slice(shown)], [true, []]);

  const other = await openGuide(t);
  await other.click('tut-close-btn');
  assert.deepEqual([isGuideSeen(other), hasMouse(other)], [true, false]);
});

test('RC16 a link in the Starter Guide does not finish it', async (t) => {
  const page = await openGuide(t);
  await page.click('tut-ai-mode-api');
  const link = page.all('#tut-ai-api-info .free-ai-key-link')[0];
  link.closest('details').open = true;
  await page.click(link);
  assert.deepEqual(page.app.opened, ['https://aistudio.google.com/apikey']);
  // The window makes room for the browser.
  await page.receive('overlay:force-close-modal');
  assert.deepEqual([page.visible('tutorial-shell'), hasMouse(page), isGuideSeen(page)], [false, false, false], 'RC15 never showed pages 2 to 5');
  await open(page, 'ask');
  assert.equal(page.toasts.at(-1)[0], 'Starter Guide Closed');
  await tab(page, 'kb');
  await open(page, 'ask');
  assert.equal(titles(page).filter((title) => title === 'Starter Guide Closed').length, 1);
});

test('RC16 the choices in the Starter Guide are saved at once', async (t) => {
  const page = await openGuide(t, { config: { autoStartWithPoe2: false, pobLabAutoMode: 'town' } });
  const choices = () => [page.el('tut-autostart-poe2').checked, chosen(page, 'tut-pob-lab-mode'), page.el('tut-ai-mode-api').checked];
  await page.click('tut-autostart-poe2');
  await page.choose('tut-pob-lab-mode', 'periodic');
  await page.click('tut-ai-mode-api');
  await page.click('tut-arrow-right');
  await page.click('tut-arrow-left');
  assert.deepEqual(choices(), [true, 'periodic', true], 'RC15 went back to the old ones');
  assert.deepEqual(pick(page.app.readConfig(), 'autoStartWithPoe2', 'pobLabAutoMode'), { autoStartWithPoe2: true, pobLabAutoMode: 'periodic' });
  assert.equal((await savedSettings(page)).aiMode, 'api');

  await page.click('tut-slim-mode');
  assert.deepEqual([chosen(page, 'tut-pob-lab-mode'), page.el('tut-pob-lab-mode').disabled], ['manual', true]);
  await page.click('tut-slim-mode');
  assert.equal(chosen(page, 'tut-pob-lab-mode'), 'periodic');

  page.answer('overlay:save-client-config', () => { throw new Error('The disk is full.'); });
  await page.click('tut-autostart-poe2');
  assert.match(lastToast(page), /Setting Not Saved: .*The disk is full\./);
  assert.deepEqual(choices(), [true, 'periodic', true], 'The box shows what is saved');
});

test('RC16 arrow keys change the option that has the focus, and turn the page everywhere else', async (t) => {
  const page = await openGuide(t);
  for (const id of ['tut-pob-lab-mode', 'tut-ai-mode-agent']) {
    await page.press(id, 'ArrowRight');
    assert.equal(page.text('tut-page-label'), '1 / 5', `RC15 turned the page (${id})`);
  }
  await page.press('tut-next-btn', 'ArrowRight');
  assert.equal(page.text('tut-page-label'), '2 / 5');
  await page.press('tut-next-btn', 'ArrowLeft');
  await page.press('tut-next-btn', 'ArrowLeft');
  assert.equal(page.text('tut-page-label'), '1 / 5');
});

test('RC16 the Starter Guide names the keys that work for this player', async (t) => {
  const readGuide = async (main) => {
    const page = await openGuide(t, { answers: main.answers });
    const pages = [];
    for (let i = 0; i < 5; i += 1) {
      if (i) await page.click('tut-arrow-right');
      pages.push(page.text('tutorial-shell'));
    }
    assert.doesNotMatch(pages.join(' '), /[{}]/);
    return pages;
  };
  const wasd = await readGuide(keysFromMain({ keys: WASD_KEYS }));
  assert.match(wasd[0], /Press F2 on any hovered item.*It is F2 instead of Ctrl\+D because of WASD movement in PoE 2\./);
  assert.match(wasd[1], /F9 grabs the hovered item\. F10 snaps your screen\. F11 grabs BOTH/);
  assert.doesNotMatch(wasd.join(' '), /Alt\+[QSA]\b|Ctrl\+D anytime/);
  const usual = await readGuide(keysFromMain());
  assert.match(usual[0], /Press Ctrl\+D on any hovered item.*If you turn on WASD movement in PoE 2, it changes to F2, unless F2 is already in use\./);
  assert.match(usual[1], /Alt\+Q grabs the hovered item/);
  const own = await readGuide(keysFromMain({ own: { priceCheck: 'F4', itemAsk: 'Alt+G' } }));
  assert.match(own[0], /Press F4 on any hovered item.*You chose this key yourself, so it does not change on its own\./, 'RC15 promised a change to F2');
  assert.match(own[1], /Alt\+G grabs the hovered item/);
});

test('RC16 the setup prompt from the Starter Guide has no tip for an agent the player may not have', async (t) => {
  const page = await openGuide(t);
  await page.click('tut-copy-agent-prompt-btn');
  const copied = page.sent('overlay:copy-clipboard').at(-1);
  assert.match(copied, /set up a watcher for all PoE2 Companion Path of Exile 2 questions/);
  assert.doesNotMatch(copied, /Agent-specific tip|Antigravity/);
});

// ------------------------------------------------------------------------------------------------------------
// Small parts of the window and the HUD
// ------------------------------------------------------------------------------------------------------------
test('RC16 the popup about an AI reply can be clicked while playing', async (t) => {
  const page = await openPage(t);
  await page.evaluate("POE2_NOTIFY_AI_READY({ badge: 'AI Replied', preview: 'Use fire resistance.', targetTab: 'kb' })");
  const from = page.sent('overlay:set-interactive').length;
  page.el('ai-ready-open-btn').dispatch('mousedown');
  assert.deepEqual(page.sent('overlay:set-interactive').slice(from), [], 'RC15 let the game have the mouse before the button was released');
  page.el('ai-ready-open-btn').dispatch('mouseup');
  page.el('ai-ready-open-btn').click();
  assert.deepEqual([page.visible('modal-shell'), page.visible('tab-kb')], [true, true]);

  // A click beside every part of the overlay still gives the mouse back to the game.
  await page.click('close-btn');
  const closed = page.sent('overlay:set-interactive').length;
  page.document.body.dispatch('mousedown');
  assert.deepEqual(page.sent('overlay:set-interactive').slice(closed), [false]);
});

test('RC16 an app that starts before the network is up still finds the update and the new guide', async (t) => {
  const RELEASES = 'GET https://api.github.com/repos/mistapitts/poe2-companion-public/releases/latest';
  const GUIDE = 'POST /api/campaign/sync';
  let isOnline = false;
  const whenOnline = (answer) => () => { if (!isOnline) throw new TypeError('Failed to fetch'); return answer; };
  const page = await openPage(t, {
    config: { autoCheckUpdatesAndGuides: true },
    answers: { [RELEASES]: whenOnline({ tag_name: 'v99.0.0', name: 'v99.0.0', body: '- Better prices', assets: [] }), [GUIDE]: whenOnline({ ok: true }) },
  });
  const tries = () => [page.sent(RELEASES).length, page.sent(GUIDE).length];
  assert.deepEqual([tries(), page.toasts], [[1, 1], []], 'Nobody asked, so nothing is reported');
  await page.advance(60_000);
  assert.deepEqual(tries(), [2, 2], 'RC15 tried it once');
  isOnline = true;
  await page.advance(119_000);
  assert.deepEqual(tries(), [2, 2], 'It waits longer each time');
  await page.advance(1000);
  await open(page, 'ask');
  assert.match(page.text('update-banner'), /New Update Available \(v99\.0\.0\)/);
  await page.advance(3 * 3600_000);
  assert.deepEqual(tries(), [3, 3]);
});

test('RC16 the HUD layout has only the parts that the player can meet', async (t) => {
  const page = await openPage(t);
  await page.receive('overlay:toggle-hud-edit');
  assert.deepEqual(page.all('.hud-widget').filter(page.visible).map((el) => el.dataset.widget), ['zoneGuide', 'whisperBar', 'toastStack'], 'RC15 had an "AI Answer" card that nothing ever showed');
});

test('RC16 the HUD is laid out again when the window gets another size', async (t) => {
  const page = await openPage(t);
  const place = () => pick(page.el('widget-whisperBar').style, 'left', 'top');
  assert.deepEqual(place(), { left: '18px', top: '925px' });
  page.evaluate('innerWidth = 1280; innerHeight = 720');
  page.document.defaultView.dispatch('resize');
  assert.deepEqual(place(), { left: '18px', top: '565px' }, 'RC15 left it below the edge of a smaller monitor');
});

const readItem = (name, more = {}) => ({ itemText: raw }) => ({ ok: true, item: { raw, name, baseType: 'Gold Ring', rarity: 'Rare', itemClass: 'Rings', mods: [], ...more }, ninjaMatch: null });

test('RC16 one item after the other can be pasted into the Price tab', async (t) => {
  const page = await openPage(t, { answers: { 'POST /api/item/parse': ({ itemText }) => readItem(/Rare\n(.*)/.exec(itemText)[1])({ itemText }) } });
  await open(page, 'price');
  for (const name of ['Doom Loop', 'Grim Coil']) {
    await page.type('price-manual-paste', RING.replace('Doom Loop', name));
    await page.click('price-parse-paste-btn');
    assert.match(page.text('price-content'), new RegExp(name));
    assert.equal(page.visible('price-manual-paste'), true, 'RC15 hid the box after the first item');
  }
  // An item from the game needs the space, and the box is one click away.
  await page.receive('overlay:open-price-check', { itemText: RING, fromHotkey: true });
  assert.equal(page.visible('price-manual-paste'), false);
  await page.click('#price-paste-wrap summary');
  assert.equal(page.visible('price-manual-paste'), true);
});

test('RC16 the Trade filter for sellers says what it does', async (t) => {
  const page = await openPage(t, { answers: { 'POST /api/item/parse': readItem('Doom Loop'), 'POST /api/trade/search': { ok: true, total: 0, listings: [] } } });
  await page.receive('overlay:open-price-check', { itemText: RING, fromHotkey: true });
  assert.equal(page.el('price-online-only').closest('label').textContent.trim(), 'Instant Buyout only');
  await page.click('price-search-btn');
  assert.equal(page.sent('POST /api/trade/search').at(-1).options.onlineMode, 'securable');
  await page.click('price-include-whispers');
  await page.click('price-search-btn');
  assert.equal(page.sent('POST /api/trade/search').at(-1).options.onlineMode, 'available');
  await page.click('price-online-only');
  await page.click('price-search-btn');
  assert.equal(page.sent('POST /api/trade/search').at(-1).options.onlineMode, 'any');
});

test('RC16 a warning of a Trade search is shown as it is, and only uniques have variants', async (t) => {
  const warning = 'Trade does not know one of the modifiers, so it was left out of the search.';
  const summary = { median: 40, min: 25, currency: 'exalted', sampleSize: 8 };
  const page = await openPage(t, { answers: { 'POST /api/item/parse': readItem('Doom Loop') } });
  await page.receive('overlay:open-price-check', { itemText: RING, fromHotkey: true });
  const search = async (answer) => {
    page.answer('POST /api/trade/search', { ok: true, total: 30, listings: [], ...answer });
    await page.click('price-search-btn');
    return page.text('price-summary-bar');
  };
  assert.equal(await search({ warning, summary }), `⚠ ${warning} | Median 40 exalted · Min 25 exalted (Top 8 of 30)`, 'RC15 spoke of variants');
  assert.match(await search({ warning, summary, baseTypeBroadened: true }), /\| Mixed-variant sample: Median 40 exalted/);
  assert.equal(await search({ warning, summary, exactVariantSummary: { ...summary, median: 55, sampleSize: 3 }, exactCohortLabel: 'Listings compared' }), `⚠ ${warning} | Listings compared: Median 55 exalted · Min 25 exalted (3 of the listings below)`);
  assert.equal(await search({ warning, listings: [{ seller: 'Trader', amount: 5, currency: 'exalted', age: '1h' }] }), `⚠ ${warning} | So there is no median price (30 total).`);
  assert.equal(await search({ warning, total: 0 }), `⚠ ${warning} | No listings found (0 total).`);
});

test('RC16 a version word in the name of a unique says nothing about its version', async (t) => {
  const row = (name, baseType, detailsId, more) => ({ name, baseType, detailsId, exaltedValue: 5, exaltedConversionVerified: true, ...more });
  const page = await openPage(t, {
    answers: {
      'GET /api/ninja/categories': { categories: [{ id: 'UniqueJewels', label: 'Unique Jewels' }] },
      'GET /api/ninja/overview': { categoryLabel: 'Uniques', rates: [
        row('Wandering Reliquary', 'Time-Lost Sapphire', 'wandering-reliquary-time-lost-sapphire'),
        row('Headhunter', 'Heavy Belt', 'headhunter-heavy-belt'),
      ] },
    },
  });
  await open(page, 'price');
  page.el('price-ritual-fallback-wrap').open = true;
  const lookUp = async (name) => {
    await page.type('price-ritual-name-input', name);
    await page.click('price-ritual-lookup-btn');
    return page.text('price-ritual-result');
  };
  const own = await lookUp('Wandering Reliquary');
  assert.match(own, /Wandering Reliquary \(Time-Lost Sapphire\).*5 ex/);
  assert.doesNotMatch(own, /⚠|Foil/, 'RC15 took it for a foil');
  assert.doesNotMatch(await lookUp('Headhunter'), /⚠/);
  assert.match(await lookUp('Foil Headhunter'), /No exact foil variant price found.*reference only/i);
  assert.match(await lookUp('Foil Wandering Reliquary'), /No exact foil variant price found.*reference only/i);
});

test('RC16 the check mark of the Zone Guide goes to the next open branch, and the back button takes it back', async (t) => {
  const page = await openPage(t, { clientLog: logText(login(), enter('The Halani Gates'), levelUp('Hero', 22)) });
  const play = async (...zones) => {
    for (const zone of zones) {
      await page.app.gameLogs(enter(zone));
      await page.advance(31_000);
    }
  };
  const press = async (button) => {
    await page.click(`zone-step-${button}-btn`);
    const step = lastToast(page).replace('Quest Step Updated: Active Quest: Act 2 · ', '');
    assert.match(page.text('zone-widget-body'), new RegExp(`Current Quest \\(Act 2 · ${step}\\)`));
    return step;
  };
  await play('Valley of the Titans', 'The Titan Grotto', 'The Ardura Caravan');
  assert.equal(await press('next'), 'Mastodon Badlands', 'RC15 went on to Deshar, past two branches');
  assert.equal(await press('prev'), 'The Titan Grotto');
  assert.equal(await press('prev'), 'Valley of the Titans');
  assert.equal(await press('next'), 'The Titan Grotto');
  assert.equal(await press('next'), 'Mastodon Badlands');
  await play('Keth', 'The Lost City', 'Buried Shrines', 'The Ardura Caravan');
  assert.equal(await press('next'), 'Mastodon Badlands');
  assert.equal(await press('next'), 'The Bone Pits');
  assert.equal(await press('next'), 'Deshar');
  assert.equal(await press('prev'), 'The Bone Pits');
});

test('RC16 a new character with the name of an earlier one does not get the build of that one', async (t) => {
  for (const isImportedFirst of [false, true]) {
    const page = await openHero(t);
    const later = (...lines) => page.app.gameLogs(...lines.flat().map((line) => line.replace('10:00:00', '11:30:00'))).then(() => page.idle());
    const importNewOne = async () => {
      await page.click('build-paste-toggle-btn');
      await page.type('build-paste-input', pobCode({ name: 'Hero', level: 2 }));
      await page.click('build-paste-import-btn');
    };
    assert.match(page.text('build-char-summary'), /^Hero .*Lvl 80 /);
    await later(login(), enter('The Riverbank'));
    if (isImportedFirst) await importNewOne();
    await later(levelUp('Hero', 2));
    assert.equal(page.visible('build-empty-state'), !isImportedFirst, 'RC15 went on with the build of the old one');
    if (!isImportedFirst) await importNewOne();
    await later(levelUp('Hero', 3));
    assert.match(page.text('build-char-summary'), /^Hero .*Lvl 2 /);
  }
});

test('RC16 Ask AI says that it does not remember earlier questions, and that Build Coach does', async (t) => {
  const page = await openHero(t, { answers: { 'POST /api/build/chat': { ok: true, answer: 'More life.', simRequests: [] } } });
  await open(page, 'ask');
  const note = 'Each question goes to the AI on its own, without the earlier ones. For a conversation about your build, use Build Coach in the Build Advisor tab.';
  assert.equal(page.text('ask-no-memory-note'), note);
  await page.type('ask-input', 'What should I upgrade next?');
  await page.click('ask-send-btn');
  assert.deepEqual([page.visible('ask-coach-mode-bar'), page.visible('ask-no-memory-note')], [true, false]);
  await page.click('ask-exit-coach-btn');
  assert.equal(page.text('ask-no-memory-note'), note);
});

test('RC16 Ask AI asks about the build that is open, and leaves Build Coach when none is', async (t) => {
  const answers = { 'POST /api/build/chat': { ok: true, answer: 'More life.', simRequests: [] } };
  const checkedBuild = async (page) => {
    await tab(page, 'ask');
    await page.type('ask-input', 'What should I upgrade next?');
    await page.click('ask-send-btn');
    return page.text('ask-coach-freshness-wrap');
  };
  const pasting = await openPage(t, { answers, builds: [savedBuild('Hero')] });
  await open(pasting, 'build');
  assert.match(await checkedBuild(pasting), /Build Check: Hero .*Lvl 80 .*Still up to date\?/);
  await tab(pasting, 'build');
  await pasting.click('build-paste-toggle-btn');
  await pasting.type('build-paste-input', pobCode({ level: 40 }));
  await pasting.click('build-paste-import-btn');
  await tab(pasting, 'ask');
  assert.match(pasting.text('ask-coach-freshness-wrap'), /Lvl 40 .*Still up to date\?/, 'RC15 asked about Hero, and Yes confirmed the other build');

  const playing = await openHero(t, { answers, builds: [savedBuild('Hero'), savedBuild('Ranger')] });
  assert.match(await checkedBuild(playing), /Build Check: Hero /);
  await playing.app.gameLogs(login(), enter('Clearfell Encampment'), levelUp('Ranger', 81), levelUp('Ranger', 82));
  await playing.idle();
  assert.equal(playing.visible('ask-coach-mode-bar'), true, 'Build Coach goes on with the saved build of the next character');
  assert.match(playing.text('ask-coach-freshness-wrap'), /Build Check: Ranger /);
  await playing.app.gameLogs(login(), enter('Clearfell Encampment'), levelUp('Mage', 3));
  await playing.idle();
  assert.equal(playing.visible('ask-coach-mode-bar'), false);
});

test('RC16 a waiting whisper is not shown any more once the player has switched that kind off', async (t) => {
  const page = await openPage(t, { config: { whisperOptions: { enabled: true, replies: REPLIES } } });
  for (const [sender, isTrade] of [['BuyerOne', true], ['Friend', false], ['BuyerTwo', true], ['BuyerThree', true]]) {
    await page.receive('overlay:whisper', { sender, isTrade, message: `Hello from ${sender}`, item: 'Gold Ring', price: '1 exalted' });
  }
  const next = async (setting) => {
    await open(page, 'settings');
    await page.click(setting);
    await save(page);
    await page.click('close-btn');
    await page.click('whisper-close-btn');
    return page.visible('widget-whisperBar') ? `${page.text('whisper-sender')} ${page.text('whisper-waiting')}`.trim() : '';
  };
  assert.equal(await next('set-whisper-trade-only'), 'BuyerTwo · 1 more waiting');
  assert.equal(await next('set-whisper-enabled'), '');
});

test('RC16 the Anoints button says when it is needed', async (t) => {
  const page = await openHero(t, { subTab: 'lab' });
  assert.match(page.el('build-lab-anoint-refresh-btn').title, /Refresh Lab does that by itself when your build has changed/);
});

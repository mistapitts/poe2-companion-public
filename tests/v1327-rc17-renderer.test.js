'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/isolated-env');
const { openPage, openHero, savedBuild, enter, login, logText, levelUp } = require('./helpers/renderer-page');
const open = (page, tab) => page.receive('overlay:open-drawer', { tab });
const playing = (...zones) => ({ clientLog: logText(login(), ...zones.map(enter), levelUp('Hero', 40)) });
const logs = async (page, ...lines) => { await page.app.gameLogs(...lines); await page.idle(); };
const guide = (page) => page.text('zone-widget-body');
const subTab = (page, name) => page.click(`.build-subtab-btn[data-bsub="${name}"]`);
const lab = {
  ok: true, socketGroupIndex: 1, nextPassives: [], respecWins: [], ascendancyOrder: [], statWeights: [], jewelPriority: [],
  supportGems: { mainSkill: 'Spark', socketGroupIndex: 1, currentSupports: [], availableNow: [{ name: 'Bleed II', tier: 0, dpsDeltaPct: 12 }] },
  anointments: [{ name: 'Swift Blood', dpsDeltaPct: 6, ehpDeltaPct: 0, emotions: ['Ire'] }],
};
const prices = (exaltedValue) => ({ ok: true, exaltedConversionVerified: true, emotions: { ire: { exaltedValue, fullName: 'Liquid Ire' } } });
const answers = { 'pob:engine-load': { ok: true }, 'pob:engine-lab-report': lab, 'GET /api/build/emotion-prices': prices(7) };

test('RC17 town navigation starts with the first quest and a HUD preview cannot advance it', async (t) => {
  const page = await openPage(t, { ...playing('The Ardura Caravan'), config: { zoneGuideOptions: { autoMinimizeInTown: true } } });
  await page.evaluate("loadZoneGuide('The Grelwood', { recordVisit: false })");
  assert.equal(page.el('widget-zoneGuide').classList.contains('zone-minimized'), false);
  assert.match(page.text('zone-widget-act'), /Preview/);
  await page.click('zone-step-next-btn');
  assert.equal(page.app.readConfig().characterProgress.hero.manualStepOrder ?? null, null);
  await page.evaluate('nudgeQuestStep(1)');
  assert.match(page.toasts.at(-1).join(' '), /Mawdun Quarry/);
});

test('RC17 side rewards are in order, Oriath is a boss zone and returning to Jungle Ruins explains the altar', async (t) => {
  const page = await openPage(t, { ...playing('Jungle Ruins', "Jiquani's Sanctum", 'Jungle Ruins'),
    config: { characterProgress: { hero: { completedDialogueZones: ["Jiquani's Sanctum"] } } } });
  assert.match(guide(page), /Place Zicoatl's Large Soul Core/);
  const zones = page.evaluate('state.allCampaignZones');
  const zone = (name) => zones.find((z) => z.name === name);
  assert.equal(zone('Oriath Harbour').isTown, false);
  assert.ok(zone('The Azak Bog').stepOrder > zone('The Matlan Waterways').stepOrder);
  assert.ok(zone('The Azak Bog').stepOrder < zone('The Drowned City').stepOrder);
  assert.equal(zone('Blighted Crypt').stepOrder, 42.5);
  const arena = zone('The Grand Arena');
  const plaza = zone('Plaza of Patrons');
  const progress = { visitedZones: [arena.name, plaza.name], checkedRewards: arena.rewards.filter((r) => r.permanent).map((r) => r.id), manualStepOrder: plaza.stepOrder };
  await page.evaluate(`state.clientConfig.characterProgress.hero = ${JSON.stringify(progress)}; nudgeQuestStep(1)`);
  assert.doesNotMatch(page.toasts.at(-1).join(' '), /Grand Arena/);
});

test('RC17 reward, quest and Verisium choices made in this login follow the first named character only', async (t) => {
  const page = await openPage(t, { clientLog: logText(login(), enter('Clearfell')) });
  await open(page, 'guide');
  await page.click('.guide-subtab-btn[data-guide-sub="buffs"]');
  const box = page.all('#guide-accordion input').find((el) => el.parentNode.textContent.includes('Permanent Cold Resistance'));
  box.checked = true;
  box.dispatch('change');
  await page.idle();
  const totals = () => page.text('guide-accordion').match(/Collected:\s*(\d+ \/ \d+)/)?.[1];
  const total = totals();
  assert.ok(total);
  await page.type('guide-search-input', 'Candlemass');
  assert.equal(totals(), total);
  await page.evaluate("toggleVerisiumEntryAtomic('v_ar_blades', true)");
  await page.evaluate('nudgeQuestStep(1)');
  await logs(page, levelUp('Hero', 7));
  const cfg = page.app.readConfig();
  assert.ok(cfg.characterProgress.hero.checkedRewards.includes('a1_beira_cold'));
  assert.ok(cfg.characterProgress.hero.manualStepOrder);
  assert.equal(Object.entries(cfg.verisiumProgressByScope).find(([scope]) => scope.endsWith('|hero'))[1].v_ar_blades.status, 'manual');
  await logs(page, login(), enter('Clearfell'), levelUp('Other', 2));
  assert.ok(!page.app.readConfig().characterProgress.other.checkedRewards.includes('a1_beira_cold'));
});

test('RC17 unnamed logout clears the live zone and cancels credit for pending choices', async (t) => {
  const page = await openPage(t, { clientLog: logText(login(), enter('The Grelwood')) });
  assert.equal(page.text('zone-widget-name'), 'The Grelwood');
  await logs(page, login());
  assert.equal(page.visible('widget-zoneGuide'), false);
});

test('RC17 personal zone notes refresh at once and display escaped text before other tips', async (t) => {
  const page = await openPage(t, playing('Clearfell'));
  await open(page, 'kb');
  await page.click('kb-new-toggle-btn');
  await page.type('kb-new-title', 'Check this route');
  await page.type('kb-new-zone', 'Clearfell');
  await page.type('kb-new-body', 'Find the left exit <north>');
  await page.click('kb-publish-btn');
  assert.match(guide(page), /Find the left exit/);
  assert.doesNotMatch(page.el('zone-widget-body').innerHTML, /<north>/);
});

test('RC17 smaller monitors keep both sides of the HUD visible and a town setting takes effect immediately', async (t) => {
  const page = await openPage(t, { ...playing('Clearfell Encampment'), config: { zoneGuideOptions: { autoMinimizeInTown: false } } });
  await page.evaluate('window.innerWidth = 800; window.innerHeight = 600; Object.assign(state.clientConfig.hudLayout.zoneGuide, { x: 1400, y: 800, width: 400, height: 280, heightSet: true }); applyHudLayout()');
  const widget = page.el('widget-zoneGuide');
  const { left, top, width, maxHeight } = widget.style;
  assert.ok(parseFloat(left) + parseFloat(width) <= 800);
  assert.ok(parseFloat(top) + parseFloat(maxHeight) <= 600);
  await open(page, 'settings');
  page.el('set-zone-automin').checked = true;
  await page.click('save-client-settings-btn');
  assert.equal(widget.classList.contains('zone-minimized'), true);
});

test('RC17 unnamed danger filters avoid existing names, and reopening a compound token preserves one chip', async (t) => {
  const token = 'ailment|flamm|freeze b|shock ch';
  const filter = { id: 'first', name: 'Waystone Filter 2', rules: [token] };
  const page = await openPage(t, { config: { dangerFilters: [filter], activeDangerFilterId: 'first' } });
  await open(page, 'regex');
  page.el('regex-limit-error').classList.remove('hidden');
  await page.click('load-active-danger-btn');
  assert.equal(page.visible('regex-limit-error'), false);
  await page.type('regex-custom-name', '');
  await page.click('regex-save-danger-btn');
  assert.equal(page.app.readConfig().dangerFilters.length, 2);
  assert.equal(page.evaluate(`splitRegexTokens('${token}').length`), 1);
});

test('RC17 Ask capture failures preserve the draft and its attachments', async (t) => {
  const page = await openPage(t);
  await page.receive('overlay:open-ask', { itemText: 'Doom Loop', screenshotBase64: 'data:image/png;base64,YQ==' });
  await page.type('ask-input', 'Should I use it?');
  await page.receive('overlay:open-ask', { copyStatus: 'failed', captureError: 'NOT_POE2_FOREGROUND' });
  assert.match(page.text('ask-chips'), /Doom Loop/);
  assert.equal(page.evaluate('getAskScreenshotsList().length'), 1);
  assert.equal(page.el('ask-input').value, 'Should I use it?');
});

test('RC17 a late Ritual scan leaves the new typed request in place', async (t) => {
  const page = await openPage(t);
  await open(page, 'price');
  page.el('price-ritual-fallback-wrap').open = true;
  const scan = page.hold('overlay:scan-ritual-ocr');
  await page.click('price-ritual-ocr-btn');
  await page.type('price-ritual-name-input', 'Divine Orb');
  await page.click('price-ritual-lookup-btn');
  await scan[0].answer({ ok: true, text: 'Exalted Orb' });
  assert.equal(page.el('price-ritual-name-input').value, 'Divine Orb');
});

test('RC17 Price Check counts eligible explicit lines and includes starred fractures', async (t) => {
  const page = await openPage(t);
  const mods = ['implicit', 'rune', 'explicit', 'explicit', 'explicit', 'fractured'].map((type, i) => ({ type, text: type, tradeStatId: 'explicit.stat_' + i }));
  const picked = (highValueMods) => {
    page.evaluate(`renderItemMods(${JSON.stringify({ mods })}, ${JSON.stringify({ highValueMods })})`);
    return page.all('#price-mods-list input[type="checkbox"]').map((box) => box.checked);
  };
  assert.deepEqual(picked([]), [false, false, true, true, true, false]);
  assert.deepEqual(picked([{ modIndex: 5, tag: 'Life' }]), [false, false, false, false, false, true]);
});

test('RC17 Economy opens the selected league even while prices load and explains the display limit', async (t) => {
  const page = await openPage(t);
  await open(page, 'ninja');
  page.evaluate("document.getElementById('ninja-league-select').value = 'Standard'; state.ninjaData = {league:'Old',browseUrl:'https://poe.ninja/old',rates:Array.from({length:151},()=>({name:'Coin',exaltedValue:1}))}; renderNinjaList()");
  assert.match(page.text('ninja-list'), /150 of 151/);
  await page.click('ninja-open-site-btn');
  assert.match(JSON.stringify(page.sent('overlay:open-external')), /standard\/currency/);
});

test('RC17 clearing a key cannot erase a draft for another provider', async (t) => {
  const page = await openPage(t, { settings: { aiMode: 'api', aiProvider: 'gemini', apiKeys: { gemini: 'fixture-value' } }, answers: { 'POST /api/providers/models': { models: [] } } });
  await open(page, 'aiSetup');
  const clear = page.hold('POST /api/settings');
  await page.click('ai-clear-key-btn');
  await page.choose('ai-provider-select', 'openai');
  await page.type('ai-api-key-input', 'draft');
  await clear[0].go();
  assert.equal(page.el('ai-api-key-input').value, 'draft');
});

test('RC17 the Character Snapshot applies the selected penalty to the XML fallback', async (t) => {
  const hero = savedBuild('Hero');
  hero.configResistancePenalty = -10;
  hero.stats.fireRes = 65;
  const page = await openHero(t, { builds: [hero] });
  assert.match(page.all('.build-res-cell')[0].textContent, /15%/);
});

test('RC17 only Spend sends a budget and a saved freshness confirmation carries through to Ask', async (t) => {
  const page = await openHero(t, { subTab: 'lab', answers: { ...answers, 'POST /api/build/goal-triage': { ok: true, recommendations: [] } } });
  await page.click('.build-goal-quick-btn[data-goal="dying"]');
  assert.equal(page.sent('POST /api/build/goal-triage')[0].budgetText, '');
  await page.evaluate("window.POE2_BUILD_COACH_BRIDGE.getBuildInfo = () => ({characterName:'Hero', confirmed:true}); renderAskCoachFreshness()");
  assert.ok(page.el('ask-coach-freshness-wrap').classList.contains('hidden'));
});

test('RC17 a pending chat turn survives a Lab render but stays out of saves and prior history', async (t) => {
  const page = await openHero(t, { subTab: 'coach', answers });
  const chat = page.hold('POST /api/build/chat');
  await page.type('build-ask-input', 'Is Spark worth keeping?');
  await page.click('build-ask-send-btn');
  await subTab(page, 'lab');
  await page.click('build-lab-refresh-btn');
  await subTab(page, 'coach');
  const saved = () => page.app.pobBridge.loadCharacterMemory('Hero').chatMessages || [];
  assert.equal(saved().length, 0);
  assert.equal((page.document.body.textContent.match(/Is Spark worth keeping\?/g) || []).length, 1);
  await chat[0].answer({ ok: true, answer: 'Keep Spark.', simRequests: [] });
  assert.deepEqual(saved().map((m) => m.text), ['Is Spark worth keeping?', 'Keep Spark.']);
});

test('RC17 an inbox folder that Windows cannot open gives a visible explanation', async (t) => {
  const page = await openPage(t, { files: { 'data/settings.json': { aiMode: 'agent-inbox' } }, answers: { 'overlay:open-folder': 'Access denied' } });
  await open(page, 'aiSetup');
  await page.type('agent-inbox-dir', page.app.dir);
  await page.click('agent-open-folder-btn');
  assert.match(page.toasts.at(-1)[0], /Could Not Open Agent Inbox/);
});

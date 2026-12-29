'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { root } = require('./helpers/isolated-env');
const { buildXml } = require('./helpers/pob-build-xml');
const { startMainApp, bringToFront, showInGame } = require('./helpers/main-app');
const { enter, logLine, login, logText, levelUp, openPage, openHero, savedBuild } = require('./helpers/renderer-page');
const { parsePobXml, getEffectiveActResistances, analyzeBuild } = require('../hub/pob-parser');
const { CurrencyRatesClient } = require('../hub/currency');
const { detectCraftingChassis, extractEconomicFeatures } = require('../hub/rare-auto-pricer');
const { parsePoe2Item } = require('../hub/item-parser');
const { KnowledgeBase } = require('../hub/kb');
const { runPublicModelCouncil } = require('../hub/ai');
const { fetchAvailableModels, callAiProvider } = require('../hub/providers');
const { readLogMessage } = require('../overlay/client-log-lines');

const area = (id, level = 'DEBUG') => logLine(`Generating level 80 area "${id}" with seed 123`, level);
const hideout = enter('Felled Hideout');
const logs = async (page, ...lines) => { await page.app.gameLogs(...lines); await page.idle(); };
const playing = (...lines) => logText(login(), ...lines, levelUp('Hero', 44));

test('RC18 DEBUG only supplies generated area IDs and a same-name claimable hideout still auto-pauses', async (t) => {
  assert.equal(readLogMessage(logLine(': You have entered Clearfell.', 'DEBUG')), '');
  assert.ok(readLogMessage(area('HideoutFelled', 'INFO')));
  const app = await startMainApp(t, { clientLog: playing(area('HideoutFelled'), hideout) });
  await bringToFront(app, 'Path of Exile 2');
  showInGame(app);
  const press = () => app.hotkeys.get('CommandOrControl+D')();
  await press();
  assert.equal(app.helper.sent('PAUSE').length, 0);
  await app.gameLogs(area('MapHideoutFelled_Claimable'), hideout);
  assert.equal(app.sentTo('overlay:zone-changed').at(-1).inSafeZone, false);
  await press();
  assert.equal(app.helper.sent('PAUSE').length, 1);
});

test('RC18 same-name area transitions update the Zone Guide in both directions', async (t) => {
  const page = await openPage(t, { clientLog: playing(area('HideoutFelled'), hideout),
    config: { zoneGuideOptions: { autoMinimizeInTown: true } } });
  const minimized = () => page.el('widget-zoneGuide').classList.contains('zone-minimized');
  assert.equal(minimized(), true);
  await logs(page, area('MapHideoutFelled_Claimable'), hideout);
  assert.equal(minimized(), false);
  await logs(page, area('HideoutFelled'));
  await logs(page, hideout);
  assert.equal(minimized(), true);
});

test('RC18 startup books after identification restore the current login only', async (t) => {
  const book = logLine(': You have received 2 Passive Skill Points.');
  const page = await openPage(t, { clientLog: logText(playing(enter('Hunting Grounds')), book,
    login(), enter('Hunting Grounds'), levelUp('Next', 9), book) });
  const map = page.app.readConfig().characterProgress;
  assert.ok(map.next.checkedRewards.includes('a1_crowbell_sp'));
  assert.ok(!map.hero?.checkedRewards?.includes('a1_crowbell_sp'));
});

test('RC18 pending manual campaign choices follow the new character and preserve existing branch completions', async (t) => {
  const existing = ['Keth', 'The Lost City', 'Buried Shrines'];
  const page = await openPage(t, { clientLog: playing(enter('Clearfell')),
    config: { characterProgress: { next: { stepsMarkedDone: existing } } } });
  await page.receive('overlay:open-drawer', { tab: 'guide' });
  await page.click('.guide-subtab-btn[data-guide-sub="buffs"]');
  const before = page.app.readConfig().characterProgress.hero;
  await logs(page, login(), enter('Mastodon Badlands'));
  const box = page.all('#guide-accordion input').find((el) => el.parentNode.textContent.includes('Permanent Cold Resistance'));
  box.checked = true;
  box.dispatch('change');
  await page.idle();
  await page.evaluate("toggleVerisiumEntryAtomic('v_ar_blades', true)");
  await page.evaluate('nudgeQuestStep(1)');
  await page.evaluate('nudgeQuestStep(1)');
  const config = () => page.app.readConfig();
  assert.deepEqual(config().characterProgress.hero, before);
  const mark = (who) => Object.entries(config().verisiumProgressByScope).find(([key]) => key.endsWith('|' + who))?.[1].v_ar_blades;
  assert.equal(mark('hero'), undefined);
  await logs(page, levelUp('Next', 10));
  const next = config().characterProgress.next;
  assert.ok(next.checkedRewards.includes('a1_beira_cold'));
  // The confirmed character has reached the Mastodon branch. Its two
  // clicks should mark the same two steps as with identification at login.
  assert.deepEqual(next.stepsMarkedDone, [...existing, 'Mastodon Badlands', 'The Bone Pits']);
  assert.equal(mark('next').status, 'manual');
});

test('RC18 legacy Crypt pins survive the reorder and a Sanctum visit alone gives no altar instruction', async (t) => {
  const page = await openPage(t, { clientLog: playing(enter("Jiquani's Sanctum"), enter('Jungle Ruins')) });
  assert.doesNotMatch(page.text('zone-widget-body'), /Place Zicoatl's Large Soul Core/);
  await logs(page, logLine('Alva: Good job with that construct.'));
  assert.match(page.text('zone-widget-body'), /Place Zicoatl's Large Soul Core/);
  await logs(page, enter('The Matlan Waterways'));
  await logs(page, enter('Jungle Ruins'));
  assert.doesNotMatch(page.text('zone-widget-body'), /Place Zicoatl's Large Soul Core/);
  await page.evaluate('state.clientConfig.characterProgress.hero.manualStepOrder = 45; renderZoneGuideWidget()');
  assert.match(page.text('zone-widget-body'), /Blighted Crypt/);
});

test('RC18 a missed identity check keeps shortcuts through three misses, a definite mismatch clears them', async (t) => {
  const app = await startMainApp(t);
  await bringToFront(app, 'Path of Exile 2');
  const original = app.winInput._send.bind(app.winInput);
  const mock = t.mock.method(app.winInput, '_send', (cmd, ...args) => cmd === 'POE_FOREGROUND_ID'
    ? Promise.resolve({ ok: false, value: 'timeout' }) : original(cmd, ...args));
  for (let i = 0; i < 3; i++) {
    await app.pollFocus();
    assert.ok(app.hotkeys.has('CommandOrControl+D'));
  }
  await app.pollFocus();
  assert.equal(app.hotkeys.size, 0);
  mock.mock.restore();
  await app.pollFocus();
  assert.ok(app.hotkeys.has('CommandOrControl+D'));
  app.helper.replies.POE_FOREGROUND_ID = '';
  await app.pollFocus();
  assert.equal(app.hotkeys.size, 0);
});

test('RC18 Inventory invalidates a frame before Escape dispatch', async (t) => {
  const source = fs.readFileSync(path.join(__dirname, '../overlay/win-helper/Poe2WinHelper.cs'), 'utf8');
  assert.match(source, /kb\.VKey == \(ushort\)Keys\.I[^;]*Interlocked\.Increment\(ref _menuVersion\)/);
  const app = await startMainApp(t, { clientLog: playing(enter('Clearfell')) });
  await bringToFront(app, 'Path of Exile 2');
  showInGame(app);
  const screen = app.helper.replies.OCR_FILE;
  app.helper.replies.MENU_VERSION = '10';
  app.helper.replies.OCR_FILE = () => { app.helper.replies.MENU_VERSION = '11'; return screen; };
  await app.hotkeys.get('CommandOrControl+D')();
  assert.equal(app.helper.sent('CAPTURE_PAUSE_OCR').length + app.helper.sent('OCR_FILE').length, 1);
  assert.equal(app.helper.sent('PAUSE').length, 0);
});

test('RC18 retry applies both Windows startup and the log watcher after a blocked write', async (t) => {
  const app = await startMainApp(t);
  const patch = { clientLogPath: path.join(root, 'Client.txt'), autoStartWithPoe2: true };
  fs.writeFileSync(patch.clientLogPath, playing(enter('The Grelwood')));
  const rename = fs.renameSync;
  const held = t.mock.method(fs, 'renameSync', (from, to) => {
    if (path.basename(to) === 'overlay-config.json') throw new Error('held');
    return rename(from, to);
  });
  assert.throws(() => app.invoke('overlay:save-client-config', patch), /blocking/);
  assert.notEqual(app.logWatcher.customPath, patch.clientLogPath);
  assert.equal(app.loginSettings.length, 0);
  held.mock.restore();
  await app.invoke('overlay:save-client-config', patch);
  assert.equal(app.logWatcher.customPath, patch.clientLogPath);
  if (process.platform === 'win32') assert.equal(app.loginSettings.at(-1).openAtLogin, true);
});

test('RC18 portable launch and save register the current executable', async (t) => {
  if (process.platform !== 'win32') return;
  const old = process.env.PORTABLE_EXECUTABLE_FILE;
  t.after(() => { if (old === undefined) delete process.env.PORTABLE_EXECUTABLE_FILE; else process.env.PORTABLE_EXECUTABLE_FILE = old; });
  const current = path.join(root, 'New Location', 'Companion.exe');
  process.env.PORTABLE_EXECUTABLE_FILE = current;
  const app = await startMainApp(t, { config: { autoStartWithPoe2: true } });
  assert.equal(app.loginSettings.at(-1).path, current);
  process.env.PORTABLE_EXECUTABLE_FILE = path.join(root, 'Moved', 'Companion.exe');
  await app.invoke('overlay:save-client-config', { autoStartWithPoe2: true });
  assert.equal(app.loginSettings.at(-1).path, process.env.PORTABLE_EXECUTABLE_FILE);
});

test('RC18 tablet lookup favors the longest matching base of the correct rarity', async () => {
  const client = new CurrencyRatesClient(root);
  client.getCategory = async () => ({ rates: [
    { name: 'Precursor Tablet', variant: 'rare', exaltedValue: 45 },
    { name: 'Delirium Precursor Tablet', variant: 'magic', exaltedValue: 80 },
    { name: 'Delirium Precursor Tablet', variant: 'rare', exaltedValue: 3 },
  ] });
  const hit = await client.lookupItem('Standard', 'Delirium Precursor Tablet', 'Tablets', null, 'Rare', 'Delirium Precursor Tablet');
  assert.equal(hit.exaltedValue, 3);
});

test('RC18 critical damage taken is defensive and Unmodifiable gear has no crafting alerts', () => {
  const features = extractEconomicFeatures({ itemClass: 'Shields', rarity: 'Rare',
    mods: [{ text: 'Hits against you have 50% reduced Critical Damage Bonus' }] });
  assert.ok(features.some((m) => m.key === 'critProtection'));
  assert.ok(!features.some((m) => m.key === 'critBonus'));
  const ring = ['Item Class: Rings', 'Rarity: Rare', 'Storm Loop', 'Sapphire Ring', '--------', 'Item Level: 82', '--------',
    '{ Prefix Modifier "A" (Tier: 1) }', '+90 to maximum Life', '{ Prefix Modifier "B" (Tier: 1) }', '30% increased Spell Damage',
    '{ Suffix Modifier "C" (Tier: 1) }', '+35% to Fire Resistance', '{ Suffix Modifier "D" (Tier: 1) }', '15% increased Cast Speed'].join('\n');
  const alerts = (text) => detectCraftingChassis(parsePoe2Item(text, { craftDetails: true }));
  assert.ok(alerts(ring).length);
  assert.deepEqual(alerts(ring + '\n--------\nUnmodifiable'), []);
});

test('RC18 PoB counts custom explicit affixes and omits support-only groups without renumbering', () => {
  const Helmet = ['Rarity: RARE', 'Storm Crown', 'Iron Crown', 'Crafted: true', 'Prefix: A', 'Prefix: B', 'Prefix: C',
    'Suffix: D', 'Suffix: E', 'Suffix: None', 'Implicits: 1', '{custom}+10 to maximum Life', '{desecrated}{custom}+10 to Dexterity'].join('\n');
  const parsed = parsePobXml(buildXml({ items: { Helmet }, groups: [{ gems: ['Rapid Casting II'] }, { gems: ['Spark'] }] }));
  assert.equal(parsed.equipped.Helmet.openSlots, 0);
  assert.deepEqual(parsed.skills.map((s) => s.index), [2]);
});

test('RC18 a known maximum survives below-cap imports and Lesser Desert Rune adds ten', () => {
  const shield = 'Rarity: UNIQUE\nRise of the Phoenix\nOmen Crest Shield\nImplicits: 0\n+5% to Maximum Fire Resistance';
  const xml = buildXml({ level: 44, items: { 'Weapon 2': shield }, config: '<Input name="resistancePenalty" number="-40"/>' })
    .replace('</Build>', '<PlayerStat stat="FireResist" value="70"/></Build>');
  assert.equal(getEffectiveActResistances(parsePobXml(xml)).fireRes, 80);
  const early = analyzeBuild({ level: 10, configResistancePenalty: 0, stats: { fireRes: 11 }, skills: [], equipped: {} });
  assert.match(JSON.stringify(early), /Lesser Desert Rune.*Raises Fire Res from 11% to 21%/);
});

test('RC18 permanent Life answers cover campaign sources without flask recovery', () => {
  const kb = new KnowledgeBase(path.join(__dirname, '..', 'kb'));
  for (const q of ['Where do I get the permanent life bonus?', 'How many permanent Life bonuses are there?']) {
    const answer = kb.formatAutoAnswerResponse(kb.selectAutoAnswerHits(q), q).answer;
    assert.match(answer, /Candlemass/);
    assert.match(answer, /Waterwheel/);
    assert.doesNotMatch(answer, /flask recovery|recovery from flasks|Tags:/i);
  }
});

test('RC18 explicit Council choices bypass migration even before the first settings save', async () => {
  const models = [];
  await runPublicModelCouncil({ cfg: { apiKeys: { openai: 'fixture' }, modelChoicesSaved: false },
    systemPrompt: 's', userPrompt: 'u', slotCount: 1, slots: [{ provider: 'openai', model: 'gpt-4o-mini' }],
    fetchImpl: async (_, init) => {
      models.push(JSON.parse(init.body).model);
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'Done.' } }] });
    } });
  assert.deepEqual([...new Set(models)], ['gpt-4o-mini']);
});

test('RC18 custom-port native and compatible endpoints keep distinct discovery and chat roots', async () => {
  for (const [suffix, base] of [['/api/chat', '/v1'], ['/api/chat/completions', '/api']]) {
    const paths = [];
    const options = { provider: 'ollama', baseUrl: 'http://127.0.0.1:11435' + suffix, fetchImpl: async (url) => {
      paths.push(new URL(url).pathname);
      return Response.json({ data: [{ id: 'local' }], choices: [{ finish_reason: 'stop', message: { content: 'Done.' } }] });
    } };
    await fetchAvailableModels(options);
    await callAiProvider({ ...options, model: 'local', userPrompt: 'u', systemPrompt: 's' });
    assert.deepEqual(paths, [base + '/models', '/api/tags', base + '/chat/completions']);
  }
});

test('RC18 Ritual OCR ignores edits that return to the starting text', async (t) => {
  const page = await openPage(t);
  await page.receive('overlay:open-drawer', { tab: 'price' });
  page.el('price-ritual-fallback-wrap').open = true;
  const input = 'price-ritual-name-input';
  await page.type(input, 'Divine Orb');
  const scan = page.hold('overlay:scan-ritual-ocr');
  await page.click('price-ritual-ocr-btn');
  await page.type(input, 'Exalted Orb');
  await page.type(input, 'Divine Orb');
  await scan[0].answer({ ok: true, text: 'Orb of Alchemy' });
  assert.equal(page.el(input).value, 'Divine Orb');
});

test('RC18 the picker accepts an enabled sibling and Shopper sends the higher of live and import levels', async (t) => {
  const gems = [{ name: 'Spark', enabled: false, isSupport: false }, { name: 'Fireball', enabled: true, isSupport: false }];
  // The XML parser resolves the enabled sibling as this group's active skill.
  const skills = [{ index: 1, activeSkill: gems[1], displayLabel: 'Fireball', gems, supports: [], enabled: true, weaponSets: [1, 2] }];
  const page = await openHero(t, { clientLog: playing(enter('Isle of Kin')), builds: [savedBuild('Hero', { level: 44, build: { skills } })],
    beforeOpen: (app) => { app.pobBridge.saveCharacterMemory('Hero', { playstyle: { primarySkills: ['Fireball'] } }); },
    answers: { 'POST /api/build/advise': { ok: true, plan: { summary: 'Plan', shoppingOptions: {} } } } });
  assert.ok(page.all('.rotation-skill-chk').some((box) => box.dataset.skillGroup === '1'));
  await page.click('.build-subtab-btn[data-bsub="shopper"]');
  const request = async () => {
    await page.click('build-generate-btn');
    return page.sent('POST /api/build/advise').at(-1).build;
  };
  assert.equal((await request()).campaignAct, 4);
  await logs(page, levelUp('Hero', 62));
  assert.equal((await request()).level, 62);
  assert.equal(page.app.pobBridge.loadSavedBuild('Hero').level, 44);
});

test('RC18 export results stay visible when a recommendation is ticked during a pending save', async (t) => {
  const lab = { ok: true, socketGroupIndex: 1, nextPassives: [], respecWins: [], ascendancyOrder: [], anointments: [], statWeights: [], jewelPriority: [],
    supportGems: { mainSkill: 'Spark', socketGroupIndex: 1, currentSupports: [], availableNow: [{ name: 'Rapid Casting II', tier: 2, dpsDeltaPct: 12 }] } };
  const page = await openHero(t, { subTab: 'lab', answers: { 'pob:engine-load': { ok: true }, 'pob:engine-lab-report': lab } });
  await page.click('build-lab-refresh-btn');
  await page.click('#build-sub-lab .build-export-open-btn');
  const pending = page.hold('pob:export-build-planner');
  const toggle = async () => {
    const chk = page.all('.export-select-chk').find((el) => el.dataset.expKind === 'supports');
    chk.checked = !chk.checked;
    chk.dispatch('change');
    await page.idle();
  };
  await page.click('build-exp-save-btn');
  await toggle();
  await pending[0].answer({ ok: false, error: 'Destination tree changed.' });
  assert.match(page.text('build-exp-status'), /Export failed: Destination tree changed/);
  await page.click('build-exp-save-btn');
  await toggle();
  await pending[1].answer({ ok: true, fileName: 'Hero.build', counts: {}, notAdded: [{ name: 'Rapid Casting II', reason: 'Already present.' }] });
  assert.match(page.text('build-exp-skipped'), /Already present/);
});

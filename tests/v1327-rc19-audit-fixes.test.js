'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { root } = require('./helpers/isolated-env');
const { buildXml } = require('./helpers/pob-build-xml');
const { startMainApp, bringToFront, showInGame } = require('./helpers/main-app');
const { enter, logLine, login, logText, levelUp, openPage, openHero, savedBuild } = require('./helpers/renderer-page');
const { parsePobXml, getEffectiveActResistances, fitPlanToBudget, parseBudgetToTradeCap, analyzeBuild } = require('../hub/pob-parser');
const { mergeAdditionsIntoBuildJson } = require('../overlay/build-planner-export');
const { CurrencyRatesClient } = require('../hub/currency');
const { extractEconomicFeatures } = require('../hub/rare-auto-pricer');
const { KnowledgeBase } = require('../hub/kb');
const { fetchAvailableModels, callAiProvider } = require('../hub/providers');

const logs = async (page, ...lines) => { await page.app.gameLogs(...lines); await page.idle(); };
const playing = (...lines) => logText(login(), ...lines, levelUp('Hero', 44));
const progress = () => ({ questProgressOrder: 38, checkedRewards: ['a1_beira_cold', 'a1_king_spirit', 'a2_kabala_sp'] });

test('RC19 relog and restart retain named progress while edits wait for confirmation', async (t) => {
  for (const restart of [false, true]) {
    const zone = enter('Ziggurat Encampment');
    const page = await openPage(t, {
      clientLog: restart ? logText(login(), zone) : playing(zone),
      config: { autoCharacter: { name: 'Hero', level: 44 }, characterProgress: { hero: progress() },
        verisiumProgressByScope: { 'conquerors_of_wraeclast|hero': { v_ar_blades: { status: 'verified' } } } },
    });
    if (!restart) await logs(page, login(), zone);
    assert.equal(page.evaluate('getActiveCharProgress().checkedRewards.length'), 3);
    assert.equal(page.evaluate('getVerisiumProgress().v_ar_blades?.status'), 'verified');
    assert.match(page.text('zone-widget-body'), /The Cisterns/);
    for (let i = 0; i < 3; i++) await page.evaluate('nudgeQuestStep(1)');
    assert.equal(page.evaluate('getActiveCharProgress().manualStepOrder'), 41);
    assert.equal(page.app.readConfig().characterProgress.hero.questProgressOrder, 38);
    await logs(page, levelUp('Hero', 45));
    const hero = page.app.readConfig().characterProgress.hero;
    assert.deepEqual([hero.manualStepOrder, hero.questProgressOrder], [41, 41]);
  }
});

test('RC19 an anonymous login owns only its edits and scans, including a switch to another character', async (t) => {
  const page = await openPage(t, { clientLog: playing(enter('Clearfell')), config: { characterProgress: { hero: progress() } } });
  await logs(page, login(), enter('Clearfell'));
  const mark = () => page.evaluate("patchCharProgressAtomic(getManualCharKey(), {manualToggle:{ rewardId:'a1_crowbell_sp', checked:true }})");
  await mark();
  await page.evaluate("toggleVerisiumEntryAtomic('v_ar_blades', true)");
  await page.evaluate('nudgeQuestStep(1)');
  await logs(page, login(), enter('Clearfell'));
  assert.equal(page.evaluate("getActiveCharProgress().checkedRewards.includes('a1_crowbell_sp')"), false);
  assert.equal(page.evaluate('getVerisiumProgress().v_ar_blades'), undefined);
  assert.equal(page.evaluate('getActiveCharProgress().manualStepOrder'), null);
  await mark();
  await page.evaluate('nudgeQuestStep(1)');
  await page.evaluate("mergeVerisiumProgressAtomic({v_ar_blades:{status:'verified',source:'tome-ocr'}})");
  await page.evaluate("mergeVerisiumProgressAtomic({v_a4_vault:{status:'auto',source:'clientlog'}})");
  assert.equal(page.evaluate('getVerisiumProgress().v_ar_blades.status'), 'verified');
  await logs(page, levelUp('Next', 2));
  const { characterProgress: map, verisiumProgressByScope: scopes } = page.app.readConfig();
  assert.deepEqual(map.next.checkedRewards, ['a1_crowbell_sp']);
  assert.ok(map.next.manualStepOrder > 0 && map.next.manualStepOrder < 10);
  assert.equal(map.hero.questProgressOrder, 38);
  assert.equal(map.default, undefined);
  assert.ok(!Object.keys(scopes).some((key) => key.endsWith('|all') || key.endsWith('|hero')));
  const entries = Object.entries(scopes).find(([key]) => key.endsWith('|next'))[1];
  assert.deepEqual([entries.v_ar_blades.status, entries.v_a4_vault.status], ['verified', 'auto']);
});

test('RC19 pre-confirmation log and Tome scans follow this login without older finds', async (t) => {
  const page = await openPage(t, { clientLog: playing(enter('Hunting Grounds')), answers: {
    'verisium:scan-tome-ocr': { ok: true, matched: [{ id: 'v_ar_blades', name: 'Blades' }] },
  } });
  await logs(page, login(), enter('Jungle Ruins'));
  await page.receive('overlay:open-drawer', { tab: 'guide' });
  await page.click('.guide-subtab-btn[data-guide-sub="verisium"]');
  await page.click('verisium-scan-log-btn');
  await page.click('verisium-scan-tome-btn');
  await logs(page, levelUp('Next', 40));
  const scopes = page.app.readConfig().verisiumProgressByScope;
  const found = Object.entries(scopes).find(([key]) => key.endsWith('|next'))[1];
  assert.equal(found.v_a3_jungle_ruins.status, 'visited');
  assert.equal(found.v_ar_blades.status, 'verified');
  assert.equal(found.v_a1_hunting_grounds, undefined);
});

test('RC19 startup restores completion dialogue and delayed books without new reward notifications', async (t) => {
  const page = await openPage(t, { clientLog: logText(login(), enter('Hunting Grounds'),
    logLine(': You have received 2 Passive Skill Points.'), enter('Jungle Ruins'), logLine('Alva: Good job with that construct.')) });
  await logs(page, levelUp('Hero', 44));
  const hero = page.app.readConfig().characterProgress.hero;
  assert.ok(hero.checkedRewards.includes('a1_crowbell_sp'));
  assert.ok(hero.completedDialogueZones.includes("Jiquani's Sanctum"));
  assert.match(page.text('zone-widget-body'), /Place Zicoatl's Large Soul Core/);
  assert.doesNotMatch(JSON.stringify(page.toasts), /Permanent Buff Auto-Checked|Quest Auto-Completed/);
});

test('RC19 a legacy Crypt pin clears after the next forward dwell', async (t) => {
  for (const zone of ['Gardens of Cecilia', 'Fallen Estates']) {
    const page = await openPage(t, { clientLog: playing(enter('Blighted Crypt')),
      config: { characterProgress: { hero: { questProgressOrder: 42, manualStepOrder: 45 } } } });
    await logs(page, enter(zone));
    await page.advance(31_000);
    assert.equal(page.app.readConfig().characterProgress.hero.manualStepOrder, null);
  }
});

test('RC19 generating another area does not re-announce the old hideout', async (t) => {
  const area = (id) => logLine('Generating level 80 area "' + id + '" with seed 123', 'DEBUG');
  const app = await startMainApp(t, { clientLog: playing(area('HideoutFelled'), enter('Felled Hideout')) });
  const zones = () => app.sentTo('overlay:zone-changed');
  const count = zones().length;
  await app.gameLogs(area('MapHideoutFelled_Claimable'));
  assert.equal(zones().length, count);
  await app.gameLogs(enter('Felled Hideout'));
  assert.equal(zones().at(-1).inSafeZone, false);
});

test('RC19 Ask Both copies and pauses, and remapped Inventory invalidates Price Check OCR', async (t) => {
  for (const action of ['Alt+A', 'CommandOrControl+D']) {
    const app = await startMainApp(t, { clientLog: playing(enter('Clearfell')) });
    const ini = path.join(app.dir, 'documents', 'My Games', 'Path of Exile 2', 'poe2_production_Config.ini');
    fs.mkdirSync(path.dirname(ini), { recursive: true });
    fs.writeFileSync(ini, '[GENERAL]\nuser_input_mode=mouse\n[ACTION_KEYS]\nopen_inventory_panel=66\n[WASD_ACTION_KEYS]\nopen_inventory_panel=73');
    await bringToFront(app, 'Path of Exile 2');
    showInGame(app);
    const screen = app.helper.replies.OCR_FILE;
    let version = 10;
    app.helper.replies.MENU_VERSION = () => String(version);
    app.helper.replies.OCR_FILE = () => {
      if (action !== 'Alt+A' && app.helper.sent('MENU_VERSION').at(-1).arg === '66') version++;
      return screen;
    };
    await app.hotkeys.get(action)();
    assert.equal(app.helper.sent('CAPTURE_PAUSE_OCR').length + app.helper.sent('OCR_FILE').length, 1);
    assert.equal(app.helper.sent('COPY_ITEM').length, 1);
    assert.equal(app.helper.sent('PAUSE').length, action === 'Alt+A' ? 1 : 0);
  }
});

function holdSettings(t) {
  const rename = fs.renameSync;
  return t.mock.method(fs, 'renameSync', (from, to) => {
    if (path.basename(to) === 'overlay-config.json') throw new Error('held');
    return rename(from, to);
  }).mock;
}

test('RC19 a recovered quit flush applies the installed Auto-Start setting', async (t) => {
  const app = await startMainApp(t);
  const lock = holdSettings(t);
  assert.throws(() => app.invoke('overlay:save-client-config', { autoStartWithPoe2: true }), /blocking/);
  assert.equal(app.loginSettings.length, 0);
  lock.restore();
  app.electronApp.emit('will-quit');
  assert.equal(app.readConfig().autoStartWithPoe2, true);
  if (process.platform === 'win32') assert.equal(app.loginSettings.at(-1).openAtLogin, true);
});

test('RC19 portable path refresh survives blocked launch migration', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const old = process.env.PORTABLE_EXECUTABLE_FILE;
  t.after(() => { if (old === undefined) delete process.env.PORTABLE_EXECUTABLE_FILE; else process.env.PORTABLE_EXECUTABLE_FILE = old; });
  const exe = path.join(root, 'Moved', 'Companion.exe');
  process.env.PORTABLE_EXECUTABLE_FILE = exe;
  const lock = holdSettings(t);
  const app = await startMainApp(t, { config: { autoStartWithPoe2: true, tradeBrowserDefaultMigrated: false } });
  assert.equal(app.loginSettings.length, 0);
  lock.restore();
  t.mock.timers.tick(3000);
  await app.pollFocus();
  if (process.platform === 'win32') assert.equal(app.loginSettings.at(-1).path, exe);
});

test('RC19 an omitted support-only main group falls back by identity and Supporting Fire stays active', () => {
  const groups = [{ gems: ['Spark'] }, { gems: ['Rapid Casting II'] }, { gems: ['Fireball'], enabled: false }, { gems: ['Supporting Fire'] }];
  const xml = (main) => buildXml({ groups, main })
    .replace('nameSpec="Supporting Fire"', 'gemId="Metadata/Items/Gems/SkillGemSupportingFire" skillId="SupportingFirePlayer" nameSpec="Supporting Fire"')
    .replace('nameSpec="Rapid Casting II"', 'gemId="Metadata/Items/Gems/SkillGemRapidCastingSupportTwo" skillId="SupportRapidCastingPlayerTwo" nameSpec="Rapid Casting II"');
  const fallback = parsePobXml(xml(2));
  assert.deepEqual([fallback.mainSkillName, fallback.mainSocketGroup], ['Spark', 1]);
  assert.deepEqual(fallback.skills.map((g) => g.index), [1, 3, 4]);
  assert.equal(parsePobXml(xml(4)).mainSkillName, 'Supporting Fire');
});

test('RC19 one multi-line desecrated affix consumes one slot, unrelated customs still consume two', () => {
  const open = (...custom) => parsePobXml(buildXml({ items: {
    'Weapon 1': ['Rarity: RARE', 'Storm Song', 'Bombard Crossbow', 'Crafted: true', 'Prefix: A', 'Prefix: B',
      'Suffix: C', 'Suffix: D', 'Implicits: 0', ...custom.map((line) => '{desecrated}{custom}' + line)].join('\n'),
  } })).equipped['Weapon 1'].openSlots;
  assert.equal(open('55% increased Grenade Damage', '10% increased Skill Effect Duration for Grenade Skills'), 1);
  assert.equal(open('35% increased Cold Damage', 'Damage Penetrates 6% Cold Resistance'), 1);
  assert.equal(open('35% increased Cold Damage', '+20 to Dexterity'), 0);
});

test('RC19 projected XML caps follow the main skill set, all-resistance mods and socketed augments', () => {
  const shield = (lines) => 'Rarity: RARE\nStorm Guard\nOmen Crest Shield\n' + lines;
  const read = (mod) => {
    const xml = buildXml({ level: 55, config: '<Input name="resistancePenalty" number="-60"/>',
      groups: [{ gems: ['Spark'], attributes: ' set1="false" set2="true" set3="false"' }],
      items: { 'Weapon 2': shield('Implicits: 0\n+4% to Maximum Lightning Resistance'), 'Weapon 2 Swap': shield(mod) } })
      .replace('</Build>', ['Fire', 'Cold', 'Lightning'].map((s) => '<PlayerStat stat="' + s + 'Resist" value="62"/>').join('') + '</Build>');
    const result = getEffectiveActResistances(parsePobXml(xml));
    return [result.fireRes, result.coldRes, result.lightningRes];
  };
  assert.deepEqual(read('Implicits: 0\n+5% to Maximum Fire Resistance'), [80, 75, 75]);
  assert.deepEqual(read('Implicits: 0\n+1% to all Maximum Resistances'), [76, 76, 76]);
  assert.deepEqual(read('Rune: Rune of the Prism\nImplicits: 2\n{rune}+20% to all Elemental Resistances\n{rune}-10% to all Maximum Elemental Resistances'), [65, 65, 65]);
  assert.deepEqual(read('Rune: Soul Core of Puhuarte\nImplicits: 1\n{rune}+2% to Maximum Fire Resistance'), [77, 75, 75]);
});

test('RC19 support merges target the final leveling interval only', () => {
  const skills = [[1, 10], [11, 100]].map((level_interval) => ({ id: 'spark', level_interval }));
  const { merged, counts } = mergeAdditionsIntoBuildJson({ skills }, { supports: [
    { id: 'rapid', target_skill_id: 'spark', target_skill_occurrence: 1 },
  ] });
  assert.equal(counts.addedSupports, 1);
  assert.deepEqual(merged.skills[0], skills[0]);
  assert.deepEqual(merged.skills[1].support_skills, ['rapid']);
});

test('RC19 alternate and repeated bracket prices do not double charge the base, Omens are reserved', () => {
  const limit = (estimatedCost, budget = '20 ex') => {
    const item = { estimatedCost };
    const plan = { recommendedOption: 'A', shoppingOptions: { A: { items: [item] } } };
    const rates = { exalted: 1, divine: 300 };
    return fitPlanToBudget(plan, { budgetCap: parseBudgetToTradeCap(budget, 300, rates), currencyRatesMap: rates, divineExaltedRate: 300 }).get(item);
  };
  for (const [price, budget, expected] of [['10 ex base (15 ex Omens)', '20 ex', 5], ['30 ex (30 ex base)', '30 ex', 30],
    ['15 ex (15 ex for the base)', '20 ex', 15], ['12 ex (30 ex for a better roll)', '20 ex', 20],
    ['200 ex (200 ex for the base)', '1 div', 200]]) {
    assert.equal(limit(price, budget).maxPrice, expected, price);
  }
  assert.ok(limit('Free (provided by the campaign)').isFree);
  for (const text of ['provided you already own it', 'as long as you have it', 'once you own it', 'when self-found',
    'with your own currency', 'when you already own a spare base']) {
    assert.equal(limit('Free ' + text).maxPrice, 20, text);
  }
});

test('RC19 critical chance protection and critical damage protection are distinct defensive comparisons', () => {
  const key = (text) => extractEconomicFeatures({ itemClass: 'Shields', rarity: 'Rare', mods: [{ text }] })[0]?.key;
  assert.equal(key('Hits against you have 25% reduced Critical Damage Bonus'), 'critProtection');
  assert.equal(key('Hits have 25% reduced Critical Hit Chance against you'), 'critChanceProtection');
  assert.equal(key('25% reduced Critical Hit Chance against you'), 'critChanceProtection');
  assert.equal(key('Hits against you have 25% reduced Critical Hit Chance'), 'critChanceProtection');
});

test('RC19 generic Tablet quotes cannot fill a specialized rarity gap', async () => {
  const client = new CurrencyRatesClient(root);
  client.getCategory = async () => ({ rates: [
    { name: 'Precursor Tablet', variant: 'rare', exaltedValue: 48 },
    { name: 'Delirium Precursor Tablet', variant: 'magic', exaltedValue: 2 },
  ] });
  const name = 'Delirium Precursor Tablet';
  const result = await client.lookupItem('Standard', name, 'Tablets', null, 'Rare', name);
  assert.ok(!result?.exaltedValue);
});

test('RC19 permanent Life answers explain the Expedition remnant', () => {
  const kb = new KnowledgeBase(path.join(__dirname, '..', 'kb'));
  const q = 'How do I get the permanent Life bonuses?';
  const { answer } = kb.formatAutoAnswerResponse(kb.selectAutoAnswerHits(q), q);
  assert.match(answer, /Expedition remnant has 10 rune slots/);
  assert.match(answer, /Medved's Boon/);
  assert.doesNotMatch(answer, /flask recovery|recovery from flasks/i);
});

test('RC19 native Ollama and unversioned local chat URLs use v1 for discovery and chat', async () => {
  for (const baseUrl of ['127.0.0.1:11435/api/generate', 'http://localhost:1234/chat/completions',
    '127.0.0.1:11434/api/chat/completions', '127.0.0.1:11434/chat/completions']) {
    const paths = [];
    const options = { provider: 'ollama', baseUrl, fetchImpl: async (url) => {
      paths.push(new URL(url).pathname);
      return Response.json({ data: [{ id: 'local' }], choices: [{ finish_reason: 'stop', message: { content: 'OK' } }] });
    } };
    await fetchAvailableModels(options);
    await callAiProvider({ ...options, model: 'local', userPrompt: 'u', systemPrompt: 's' });
    assert.deepEqual(paths, ['/v1/models', '/api/tags', '/v1/chat/completions']);
  }
});

test('RC19 Instant Build Check follows the Lab act and the export drawer refreshes changes after saving', async (t) => {
  const lab = { ok: true, socketGroupIndex: 1, nextPassives: [], respecWins: [], ascendancyOrder: [], anointments: [], statWeights: [], jewelPriority: [],
    scenarios: { bossing: { life: 1000, fireRes: 60, coldRes: 75, lightningRes: 75, combinedDps: 100 } },
    supportGems: { mainSkill: 'Spark', socketGroupIndex: 1, currentSupports: [],
      availableNow: ['Rapid Casting II', 'Controlled Destruction'].map((name) => ({ name, tier: 2, dpsDeltaPct: 12 })) } };
  const page = await openHero(t, { subTab: 'lab', clientLog: playing(enter('Isle of Kin')), builds: [savedBuild('Hero', { level: 44 })],
    answers: { 'pob:engine-load': { ok: true }, 'pob:engine-lab-report': lab } });
  await page.click('build-lab-refresh-btn');
  const request = page.sent('pob:analyze-build').at(-1);
  assert.equal(request.build.campaignAct, 4);
  assert.match(JSON.stringify(analyzeBuild(request.build, request)), /60% \/ 75%/);
  const select = async (i) => {
    const box = page.all('.export-select-chk').filter((el) => el.dataset.expKind === 'supports')[i];
    box.checked = true;
    box.dispatch('change');
    await page.idle();
  };
  await select(0);
  await page.click('#build-sub-lab .build-export-open-btn');
  const pending = page.hold('pob:export-build-planner');
  await page.click('build-exp-save-btn');
  await select(1);
  await pending[0].answer({ ok: false, error: 'Try again' });
  assert.equal(page.all('.build-exp-sup-target-select').length, 2);
  assert.match(page.text('build-exp-status'), /Try again/);
  await page.click('build-exp-save-btn');
  await page.click('build-exp-clear-btn');
  await pending[1].answer({ ok: true, fileName: 'Hero.build', counts: {} });
  assert.match(page.text('build-export-drawer'), /Current Character Only/);
  assert.match(page.text('build-exp-status'), /Saved Hero.build/);
});

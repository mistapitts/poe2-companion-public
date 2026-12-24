'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { root } = require('./helpers/isolated-env');
const { buildXml } = require('./helpers/pob-build-xml');
const { startMainApp } = require('./helpers/main-app');
const { enter, logLine, login, logText, levelUp, openPage, openHero, savedBuild } = require('./helpers/renderer-page');
const { parsePobXml, getEffectiveActResistances, fitPlanToBudget, parseBudgetToTradeCap } = require('../hub/pob-parser');
const { mergeAdditionsIntoBuildJson, finalPassives } = require('../overlay/build-planner-export');
const { CurrencyRatesClient } = require('../hub/currency');
const { buildFallbackAutoPriceQuery } = require('../hub/rare-auto-pricer');
const { fetchAvailableModels, callAiProvider } = require('../hub/providers');

const logs = async (page, ...lines) => { await page.app.gameLogs(...lines); await page.idle(); };
const playing = (zone = 'Clearfell') => logText(login(), enter(zone), levelUp('Hero', 44));
const scope = 'conquerors_of_wraeclast|';
const mark = async (page) => {
  await page.evaluate("patchCharProgressAtomic(getManualCharKey(), {manualToggle:{ rewardId:'a1_crowbell_sp', checked:true }})");
  await page.evaluate("toggleVerisiumEntryAtomic('v_ar_blades', true)");
  await page.evaluate('nudgeQuestStep(1)');
};
const progress = (page) => [
  page.evaluate("getActiveCharProgress().checkedRewards.includes('a1_crowbell_sp')"),
  page.evaluate('getVerisiumProgress().v_ar_blades?.status'),
  page.evaluate('getActiveCharProgress().manualStepOrder'),
];
const verisium = async (page) => {
  await page.receive('overlay:open-drawer', { tab: 'guide' });
  await page.click('.guide-subtab-btn[data-guide-sub="verisium"]');
};

test('RC20 at level 100 edits survive restart in the same login and expire on a genuine relog', async (t) => {
  const page = await openPage(t, { config: { autoCharacter: { name: 'Hero', level: 100 } },
    clientLog: logText(login(), enter('Jungle Ruins')) });
  await mark(page);
  const expected = progress(page);
  assert.ok(expected[0] && expected[1] && expected[2]);
  const restarted = await openPage(t, { config: page.app.readConfig() });
  assert.deepEqual(progress(restarted), expected);
  await logs(page, login(), enter('Clearfell'));
  assert.deepEqual(progress(page), [false, undefined, null]);
  assert.ok(!page.app.readConfig().guideEdits);
});

test('RC20 character select queues the first ticks and Next uses only this login’s zone', async (t) => {
  for (const prior of [false, true]) {
    const page = await openPage(t, { clientLog: prior ? playing('The Cisterns') : logText(login()) });
    if (prior) await logs(page, login());
    await mark(page);
    await logs(page, enter('Clearfell'));
    assert.deepEqual(progress(page).slice(0, 2), [true, 'manual']);
    await logs(page, levelUp('Next', 2));
    const cfg = page.app.readConfig();
    assert.deepEqual(cfg.characterProgress.next.checkedRewards, ['a1_crowbell_sp']);
    assert.ok(cfg.characterProgress.next.manualStepOrder > 0 && cfg.characterProgress.next.manualStepOrder < 10);
    assert.equal(cfg.verisiumProgressByScope[scope + 'next'].v_ar_blades.status, 'manual');
  }
});

test('RC20 same-path file replacement discards the anonymous queue', async (t) => {
  const page = await openPage(t, { clientLog: playing() });
  await logs(page, login(), enter('Clearfell'));
  await mark(page);
  const file = page.app.logPath;
  fs.renameSync(file, file + '.old');
  fs.writeFileSync(file, logText(enter('The Grelwood'), levelUp('Newbie', 5)));
  await page.app.logWatcher.refreshNow();
  await page.idle();
  assert.deepEqual(progress(page), [false, undefined, null]);
  assert.ok(!page.app.readConfig().guideEdits);
});

test('RC20 a party correction restores the friend and replays only pending choices for the player', async (t) => {
  const page = await openPage(t, { clientLog: playing(), config: {
    characterProgress: { friend: { checkedRewards: ['older'], manualStepOrder: 7, questProgressOrder: 7 } },
    verisiumProgressByScope: { [scope + 'friend']: { v_ar_blades: { status: 'verified' } } },
  } });
  await logs(page, login(), enter('Ogham Farmlands'));
  await page.advance(31000);
  await mark(page);
  await logs(page, levelUp('Friend', 35));
  assert.ok(page.app.readConfig().characterProgress.friend.checkedRewards.includes('a1_crowbell_sp'));
  await logs(page, logLine(': Friend has left the area.'));
  await logs(page, levelUp('Hero', 45));
  const cfg = page.app.readConfig();
  assert.deepEqual(cfg.characterProgress.friend.checkedRewards, ['older']);
  assert.equal(cfg.characterProgress.friend.manualStepOrder, 7);
  assert.equal(cfg.verisiumProgressByScope[scope + 'friend'].v_ar_blades.status, 'verified');
  assert.deepEqual(progress(page), [true, 'manual', 11]);
});

test('RC20 Next rebases on Ogham Farmlands instead of the earlier Red Vale route', async (t) => {
  const page = await openPage(t, { clientLog: playing('The Red Vale'), config: { characterProgress: { hero: { questProgressOrder: 5 } } } });
  await logs(page, login(), enter('The Grim Tangle'), enter('Cemetery of the Eternals'), enter('Hunting Grounds'), enter('Ogham Farmlands'));
  await page.advance(31000);
  await page.evaluate('nudgeQuestStep(1)');
  assert.equal(progress(page)[2], 11);
  await logs(page, levelUp('Hero', 45));
  assert.equal(page.app.readConfig().characterProgress.hero.manualStepOrder, 11);
});

test('RC20 Back survives startup dialogue and a dwell in the chosen zone', async (t) => {
  const clientLog = playing('Jungle Ruins') + logText(logLine('Alva: Good job with that construct.'));
  const first = await openPage(t, { clientLog });
  await first.evaluate('nudgeQuestStep(-1)');
  const pin = progress(first)[2];
  assert.ok(pin);
  const page = await openPage(t, { config: first.app.readConfig() });
  assert.equal(progress(page)[2], pin);
  await logs(page, enter("Jiquani's Sanctum"));
  await page.advance(31_000);
  await logs(page, enter('Ziggurat Encampment'));
  assert.equal(progress(page)[2], pin);
});

test('RC20 migration corrects both old Crypt orders before advancing into Gardens', async (t) => {
  const page = await openPage(t, { clientLog: playing('Blighted Crypt'),
    config: { characterProgress: { hero: { manualStepOrder: 45, questProgressOrder: 45 } } } });
  await logs(page, enter('Gardens of Cecilia'));
  await page.advance(31_000);
  const hero = page.app.readConfig().characterProgress.hero;
  assert.equal(hero.manualStepOrder, null);
  assert.equal(hero.questProgressOrder, page.evaluate("findCampaignZoneByName('Gardens of Cecilia').stepOrder"));
});

test('RC20 a reset from the previous character never deletes a verified record', async (t) => {
  const page = await openPage(t, { clientLog: playing(), config: { verisiumProgressByScope: {
    [scope + 'hero']: { v_ar_blades: { status: 'manual_off' } },
    [scope + 'next']: { v_ar_blades: { status: 'verified', source: 'tome-ocr' } },
  } } });
  await logs(page, login(), enter('Clearfell'));
  await page.evaluate("toggleVerisiumEntryAtomic('v_ar_blades', null, {reset:true})");
  await logs(page, levelUp('Next', 2));
  assert.equal(progress(page)[1], 'verified');
});

test('RC20 single-character scans show earlier finds without assigning them to the next character', async (t) => {
  const page = await openPage(t, { clientLog: playing('Hunting Grounds') + logText(logLine("Farrow: These inscriptions... I've never laid eyes on them before.")) });
  await logs(page, login(), enter('Jungle Ruins'));
  await verisium(page);
  await page.click('verisium-scan-log-btn');
  assert.equal(page.evaluate('getVerisiumProgress().v_a1_hunting_grounds?.status'), 'auto');
  await logs(page, levelUp('Next', 40));
  assert.equal(page.evaluate('getVerisiumProgress().v_a1_hunting_grounds'), undefined);
  assert.equal(page.evaluate('getVerisiumProgress().v_a3_jungle_ruins.status'), 'visited');
});

test('RC20 Tome and log scan results follow the starting league through confirmation', async (t) => {
  for (const tome of [true, false]) {
    const page = await openPage(t, { clientLog: playing() });
    await logs(page, login(), enter('Jungle Ruins'));
    await verisium(page);
    const waiting = page.hold(tome ? 'verisium:scan-tome-ocr' : 'verisium:scan-log');
    await page.click(tome ? 'verisium-scan-tome-btn' : 'verisium-scan-log-btn');
    page.evaluate("state.hubSettings.poe2League = 'Standard'");
    await waiting[0].answer({ ok: true, matched: [{ id: 'v_ar_blades', name: 'Blades' }], detected: { v_ar_blades: { status: 'auto' } } });
    await logs(page, levelUp('Next', 41));
    const scopes = page.app.readConfig().verisiumProgressByScope;
    assert.deepEqual(Object.keys(scopes), [scope + 'next']);
    assert.equal(scopes[scope + 'next'].v_ar_blades.status, tome ? 'verified' : 'auto');
  }
});

test('RC20 a confirmed Tome scan cannot cross a relog and new questions do not carry the old name', async (t) => {
  const page = await openPage(t, { clientLog: playing(), answers: { 'POST /api/ask': { ok: true, answer: 'A note.' } } });
  await verisium(page);
  const waiting = page.hold('verisium:scan-tome-ocr');
  await page.click('verisium-scan-tome-btn');
  await logs(page, login(), enter('Clearfell'));
  await waiting[0].answer({ ok: true, matched: [{ id: 'v_ar_blades', name: 'Blades' }] });
  assert.deepEqual(page.app.readConfig().verisiumProgressByScope, {});
  await page.receive('overlay:open-drawer', { tab: 'ask' });
  await page.type('ask-input', 'Where is the next waypoint?');
  await page.click('ask-send-btn');
  assert.equal(page.sent('POST /api/ask').at(-1).characterName, '');
});

test('RC20 an offline first build receives the manual Verisium entries', async (t) => {
  const page = await openPage(t, { builds: [savedBuild('Hero')], answers: { 'pob:engine-status': { available: true } } });
  await page.evaluate("toggleVerisiumEntryAtomic('v_ar_blades',true)");
  await page.receive('overlay:open-drawer', { tab: 'build' });
  if (!page.evaluate('getLoadedBuildCharacterName()')) await page.click('build-open-saved-btn');
  assert.equal(page.evaluate('getLoadedBuildCharacterName()'), 'Hero');
  assert.equal(progress(page)[1], 'manual');
  assert.equal(page.app.readConfig().verisiumProgressByScope[scope + 'hero'].v_ar_blades.status, 'manual');
});

test('RC20 final refunds preserve earlier notes, keep survivors through level 100 and bound replacement paths', () => {
  const early = { id: 'early', additional_text: 'Keep this note', level_interval: [1, 50] };
  const late = { id: 'late', level_interval: [51, 90] };
  const removedPassives = [{ name: 'Refund', ids: ['late'] }];
  const merge = (extra, passives) => mergeAdditionsIntoBuildJson({ passives: [early, late, ...extra] }, { removedPassives, passives });
  const replacement = merge([], [{ id: 'replacement' }]);
  assert.deepEqual(replacement.merged.passives[0], early);
  assert.deepEqual(replacement.merged.passives[1].level_interval, [51, 90]);
  assert.equal(replacement.counts.removedPassives, 1);
  const survivor = merge(['path'], []);
  assert.deepEqual(survivor.merged.passives[0], early);
  assert.equal(finalPassives(survivor.merged.passives)[0].level_interval[1], 100);
  const empty = merge([], []);
  assert.deepEqual(empty.merged.passives, [early, late]);
  assert.equal(empty.counts.removedPassives, 0);
  assert.match(empty.notAdded[0].reason, /leveling/);
  const path = mergeAdditionsIntoBuildJson({ passives: [early, { ...late, level_interval: [51, 100] }] },
    { passives: [{ id: 'overload' }] });
  assert.deepEqual(path.merged.passives.at(-1).level_interval, [51, 100]);
});

test('RC20 late supports respect the parent interval, earlier copies and five occupied sockets', () => {
  const merge = (support_skills) => mergeAdditionsIntoBuildJson({ skills: [{ id: 'spark', level_interval: [1, 100], support_skills }] },
    { supports: [{ id: 'rapid', target_skill_id: 'spark' }] });
  const once = { id: 'rapid', level_interval: [15, 30] };
  const result = merge([once]);
  assert.equal(result.counts.addedSupports, 1);
  assert.deepEqual(result.merged.skills[0].support_skills, [once, { id: 'rapid', level_interval: [31, 100] }]);
  const early = Array.from({ length: 5 }, (_, i) => ({ id: 'support' + i, level_interval: [80, 89] }));
  const now = { id: 'last', level_interval: [90, 100] };
  const sockets = merge([...early, now]).merged.skills[0].support_skills;
  assert.deepEqual(sockets.at(-1).level_interval, [90, 100]);
  assert.equal(sockets.filter(({ level_interval: [a, b] }) => a <= 85 && b >= 85).length, 5);
});

test('RC20 XML caps use allocated jewels and ignore the shield opposite an empty active set', () => {
  const shield = 'Rarity: RARE\nBright Guard\nOmen Crest Shield\nImplicits: 0\n+3% to Maximum Fire Resistance';
  const gem = 'Rarity: MAGIC\nRuby\nImplicits: 0\n+1% to Maximum Fire Resistance';
  const read = (nodes) => {
    const xml = buildXml({ level: 55, config: '<Input name="resistancePenalty" number="-60"/>',
      items: { 'Weapon 2 Swap': shield }, nodes, jewels: { 28544: gem } })
      .replace('</Build>', '<PlayerStat stat="FireResist" value="62"/></Build>');
    return getEffectiveActResistances(parsePobXml(xml)).fireRes;
  };
  assert.equal(read([54447]), 75);
  assert.equal(read([54447, 28544]), 76);
});

test('RC20 ordered multi-line custom signatures occupy one slot, with no cross-tag joins', () => {
  const open = (...lines) => parsePobXml(buildXml({ items: { Helmet: ['Rarity: RARE', 'Night Crown', 'Iron Crown',
    'Crafted: true', 'Prefix: A', 'Prefix: B', 'Suffix: C', 'Suffix: D', 'Implicits: 0',
    ...lines.map((line) => '{custom}' + line)].join('\n') } })).equipped.Helmet.openSlots;
  assert.equal(open('25% increased Armour', '+10 to maximum Life'), 0);
  assert.equal(open('25% increased Armour', '+22 to maximum Life'), 1);
  assert.equal(open('12% increased Evasion and Energy Shield', '+12 to Spirit'), 1);
  assert.equal(open('+10 to Armour', '+15 to Evasion Rating', '20% increased Armour and Evasion'), 1);
  assert.equal(open('25% increased Armour', '{bloodmarked}+10 to maximum Life'), 0);
  assert.equal(open('25% increased Armour', '+10 to Strength'), 0);
});

test('RC20 Shopper separates mandatory charges from alternatives, negations and actual breakdowns', () => {
  const planFor = (estimatedCost, boots = false) => {
    const first = { estimatedCost };
    const items = boots ? [first, { estimatedCost: '4 ex' }] : [first];
    const option = { items };
    const plan = { recommendedOption: 'A', shoppingOptions: { A: option } };
    const rates = { exalted: 1, divine: 300 };
    const limits = fitPlanToBudget(plan, { budgetCap: parseBudgetToTradeCap('20 ex', 300, rates), currencyRatesMap: rates, divineExaltedRate: 300 });
    return { cap: limits.get(first).maxPrice, plan };
  };
  assert.equal(planFor('10 ex base (6 ex for an Omen + 4 ex crafting)', true).cap, 6);
  assert.equal(planFor('10 ex base (15 ex if you buy a crafted version)').cap, 10);
  assert.equal(planFor('15 ex (10 ex base + 5 ex craft)').cap, 15);
  const negative = planFor('10 ex (no omens needed)', true);
  assert.equal(negative.plan.shoppingOptions.A.totalEstimatedCost, 'up to 14 ex');
  assert.doesNotMatch(JSON.stringify(negative.plan), /unknown/i);
});

test('RC20 magic specialized Tablets cannot take a generic price and negative maxima relax toward zero', async () => {
  const client = new CurrencyRatesClient(root);
  client.getCategory = async () => ({ rates: [{ name: 'Precursor Tablet', variant: 'magic', exaltedValue: 48 }] });
  const lookup = (name) => client.lookupItem('Standard', name, 'Tablets', null, 'Magic', name);
  assert.ok(!(await lookup('Shining Delirium Precursor Tablet of Wealth'))?.exaltedValue);
  assert.equal((await lookup('Shining Precursor Tablet of Wealth')).exaltedValue, 48);
  const original = { query: { stats: [{ type: 'and', filters: [{ value: { max: -20.5 } }] }] } };
  const fallback = buildFallbackAutoPriceQuery(original, { totalFound: 0 });
  assert.ok(fallback.query.stats[0].filters[0].value.max > -20);
  assert.equal(original.query.stats[0].filters[0].value.max, -20.5);
});

test('RC20 local discovery and chat share the explicit route or the proxy prefix', async () => {
  for (const [baseUrl, models, chat] of [
    ['localhost:8080/chat/completions', '/models', '/chat/completions'],
    ['localhost:8080/models', '/models', '/chat/completions'],
    ['localhost:1234/chat/completions', '/models', '/chat/completions'],
    ['localhost:11434/ollama', '/ollama/api/tags', '/ollama/v1/chat/completions'],
    ...['chat', 'generate', 'tags'].map((suffix) => ['localhost:8080/proxy/api/' + suffix, '/proxy/api/tags', '/proxy/v1/chat/completions']),
  ]) {
    const routes = [];
    const opts = { provider: 'ollama', baseUrl, fetchImpl: async (url) => {
      const route = new URL(url).pathname;
      routes.push(route);
      if (route === models) return Response.json({ models: [{ name: 'local' }] });
      if (route === chat) return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'Done' } }] });
      return new Response('Missing', { status: 404 });
    } };
    assert.equal((await fetchAvailableModels(opts))[0].id, 'local');
    assert.equal((await callAiProvider({ ...opts, model: 'local', userPrompt: 'u', systemPrompt: 's' })).text, 'Done');
    assert.ok(routes.includes(models) && routes.includes(chat));
  }
});

test('RC20 Quick Update saves the third weapon set in the exported XML', async (t) => {
  const item = 'Rarity: RARE\nStill Song\nDueling Wand\nImplicits: 0\n20% increased Spell Damage';
  const slot = 'Weapon 1 Set 3';
  const page = await openHero(t, { subTab: 'shopper', answers: {
    'pob:engine-simulate-whatif': { ok: true, slots: [slot], appliedItemCount: 1, exportedXml: buildXml({ items: { [slot]: item } }) },
  } });
  await page.click('build-quick-slot-toggle-btn');
  await page.choose('build-quick-slot-select', 'Weapon 1');
  await page.type('build-quick-slot-text', item);
  await page.click('build-quick-slot-apply-btn');
  assert.equal(page.sent('pob:save-build').at(-1)._reparseFromRawXml, true);
  assert.match(JSON.stringify(page.toasts), /Weapon 1 Set 3/);
});

test('RC20 a portable registration error leaves the refresh pending until registration succeeds', async (t) => {
  const old = process.env.PORTABLE_EXECUTABLE_FILE;
  t.after(() => { if (old === undefined) delete process.env.PORTABLE_EXECUTABLE_FILE; else process.env.PORTABLE_EXECUTABLE_FILE = old; });
  process.env.PORTABLE_EXECUTABLE_FILE = path.join(root, 'Moved', 'Companion.exe');
  const app = await startMainApp(t);
  const register = app.electronApp.setLoginItemSettings;
  let attempts = 0;
  app.electronApp.setLoginItemSettings = (settings) => {
    if (++attempts === 1) throw new Error('registration busy');
    register(settings);
  };
  await app.invoke('overlay:save-client-config', { autoStartWithPoe2: true });
  await app.pollFocus();
  await app.pollFocus();
  if (process.platform === 'win32') {
    assert.equal(attempts, 2);
    assert.equal(app.loginSettings.at(-1).path, process.env.PORTABLE_EXECUTABLE_FILE);
  }
});

test('RC20 a second refresh keeps the completed save and skipped selections', async (t) => {
  const lab = { ok: true, socketGroupIndex: 1, nextPassives: [], respecWins: [], ascendancyOrder: [], anointments: [], statWeights: [], jewelPriority: [],
    scenarios: { bossing: { life: 1000, combinedDps: 100 } },
    supportGems: { mainSkill: 'Spark', socketGroupIndex: 1, currentSupports: [],
      availableNow: ['Rapid Casting II', 'Controlled Destruction'].map((name) => ({ name, tier: 2, dpsDeltaPct: 12 })) } };
  const page = await openHero(t, { subTab: 'lab', answers: { 'pob:engine-load': { ok: true }, 'pob:engine-lab-report': lab } });
  await page.click('build-lab-refresh-btn');
  const choose = async (index, value) => {
    const box = page.all('.export-select-chk').filter((el) => el.dataset.expKind === 'supports')[index];
    box.checked = value;
    box.dispatch('change');
    await page.idle();
  };
  await choose(0, true);
  await page.click('#build-sub-lab .build-export-open-btn');
  const save = page.hold('pob:export-build-planner');
  await page.click('build-exp-save-btn');
  await choose(1, true);
  const list = page.hold('pob:list-build-planner-files');
  await save[0].answer({ ok: true, fileName: 'Hero.build', counts: {}, skippedSupportDetails: [{ name: 'Rapid Casting II', reason: 'Already present.' }] });
  await choose(1, false);
  assert.equal(list.length, 2);
  await list[1].answer({ files: [] });
  await list[0].answer({ files: [] });
  assert.match(page.text('build-exp-status'), /Saved Hero.build/);
  assert.match(page.text('build-exp-skipped'), /Rapid Casting II.*Already present/);
});

test('RC20 an unconfirmed login that outgrows the watcher tail still detects an intervening relog', async (t) => {
  const page = await openPage(t, { clientLog: logText(login(), enter('Hunting Grounds')) });
  await mark(page);
  const config = page.app.readConfig();
  const gap = logText(logLine('Loading area')).repeat(9000);
  assert.ok(Buffer.byteLength(gap) > 524288);
  fs.appendFileSync(page.app.logPath, gap);
  const same = await openPage(t, { config });
  assert.deepEqual(progress(same), progress(page));
  fs.appendFileSync(page.app.logPath, logText(login()) + gap + logText(enter('Clearfell')));
  const other = await openPage(t, { config });
  assert.deepEqual(progress(other), [false, undefined, null]);
});

test('RC20 a failed portable path refresh retries even when the saved preference already matches', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const old = process.env.PORTABLE_EXECUTABLE_FILE;
  t.after(() => { if (old === undefined) delete process.env.PORTABLE_EXECUTABLE_FILE; else process.env.PORTABLE_EXECUTABLE_FILE = old; });
  const exe = path.join(root, 'Moved', 'Companion.exe');
  process.env.PORTABLE_EXECUTABLE_FILE = exe;
  const rename = fs.renameSync;
  const held = t.mock.method(fs, 'renameSync', (from, to) => {
    if (path.basename(to) === 'overlay-config.json') throw new Error('held');
    return rename(from, to);
  });
  const app = await startMainApp(t, { config: { autoStartWithPoe2: true, tradeBrowserDefaultMigrated: false } });
  held.mock.restore();
  const register = app.electronApp.setLoginItemSettings;
  let attempts = 0;
  app.electronApp.setLoginItemSettings = (settings) => {
    if (++attempts === 1) throw new Error('registration busy');
    register(settings);
  };
  for (let i = 0; i < 3; i++) {
    t.mock.timers.tick(3000);
    await app.pollFocus();
  }
  if (process.platform === 'win32') {
    assert.equal(attempts, 2);
    assert.equal(app.loginSettings.at(-1).path, exe);
  }
});

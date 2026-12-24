'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
require('./helpers/isolated-env');
const { buildXml } = require('./helpers/pob-build-xml');
const { startMainApp } = require('./helpers/main-app');
const { enter, logLine, login, logText, levelUp, openPage, openHero, savedBuild, pobCode } = require('./helpers/renderer-page');
const { parsePobXml, getEffectiveActResistances, fitPlanToBudget, parseBudgetToTradeCap } = require('../hub/pob-parser');
const { mergeAdditionsIntoBuildJson } = require('../overlay/build-planner-export');
const { fetchAvailableModels, callAiProvider } = require('../hub/providers');

const logs = async (page, ...lines) => {
  fs.appendFileSync(page.app.logWatcher.filePath, logText(...lines));
  await page.app.logWatcher.refreshNow();
  await page.idle();
};
const playing = (zone = 'Clearfell') => logText(login(), enter(zone), levelUp('Hero', 44));
const gap = logText(logLine('Loading area')).repeat(11000);
const scope = 'conquerors_of_wraeclast|';
const tick = (page, checked = true, rewardId = 'a1_crowbell_sp') => page.evaluate(
  'patchCharProgressAtomic(getManualCharKey(), ' + JSON.stringify({ manualToggle: { rewardId, checked } }) + ')');
const rune = (page) => page.evaluate("toggleVerisiumEntryAtomic('v_ar_blades', true)");
const guide = async (page, sub = 'verisium') => {
  await page.receive('overlay:open-drawer', { tab: 'guide' });
  await page.click('.guide-subtab-btn[data-guide-sub="' + sub + '"]');
};
const pin = (page) => page.evaluate('getActiveCharProgress().manualStepOrder');
const next = (page) => page.evaluate('nudgeQuestStep(1)');

test('RC21 a long login accepts a new batch after assignment and restart, even with only chat in the tail', async (t) => {
  const first = await openPage(t, { clientLog: logText(login(), enter('Clearfell')) });
  await tick(first);
  await logs(first, levelUp('Hero', 44));
  fs.appendFileSync(first.app.logPath, gap);
  const page = await openPage(t, { config: first.app.readConfig() });
  assert.equal(page.evaluate('pendingLogin()'), true);
  await tick(page, true, 'a2_probe_reward');
  await rune(page);
  await logs(page, levelUp('Hero', 45));
  const cfg = page.app.readConfig();
  assert.deepEqual(cfg.characterProgress.hero.checkedRewards, ['a1_crowbell_sp', 'a2_probe_reward']);
  assert.equal(cfg.verisiumProgressByScope[scope + 'hero'].v_ar_blades.status, 'manual');
});

test('RC21 identical offsets in a rewritten log and separate long logins cannot share pending checks', async (t) => {
  const original = logText(login(), enter('Clearfell')) + gap;
  const page = await openPage(t, { clientLog: original, config: { autoCharacter: { name: 'Hero', level: 100 } } });
  await rune(page);
  const cfg = page.app.readConfig();
  assert.ok(cfg.guideEdits?.session);
  for (const text of [original.replaceAll('10:00:00', '11:00:00'), original + logText(login()) + gap]) {
    fs.writeFileSync(page.app.logPath, text);
    const restarted = await openPage(t, { config: cfg });
    assert.notEqual(restarted.app.readConfig().guideSession, cfg.guideSession);
    await logs(restarted, levelUp('Next', 5));
    assert.ok(!restarted.app.readConfig().verisiumProgressByScope[scope + 'next']?.v_ar_blades);
  }
});

test('RC21 a late start queues edits when the login and all zones have left the startup tail', async (t) => {
  const page = await openPage(t, { clientLog: logText(login(), enter('Clearfell')) + gap,
    config: { autoCharacter: { name: 'Hero', level: 100 } } });
  await rune(page);
  await logs(page, levelUp('Next', 5));
  const records = page.app.readConfig().verisiumProgressByScope;
  assert.equal(records[scope + 'next'].v_ar_blades.status, 'manual');
  assert.ok(!records[scope + 'hero']);
});

test('RC21 a live in-place rewrite with an identical header and file size drops the old session', async (t) => {
  const header = logText(enter('Clearfell'));
  const body = logText(login(), enter('The Red Vale'));
  const page = await openPage(t, { clientLog: header + body });
  await tick(page);
  const old = page.app.readConfig().guideSession;
  fs.writeFileSync(page.app.logPath, header + body.replaceAll('10:00:00', '10:00:01'));
  await page.app.logWatcher.refreshNow();
  await page.idle();
  assert.notEqual(page.app.readConfig().guideSession, old);
  assert.equal(page.evaluate('pendingLogin()'), true);
  assert.ok(!page.app.readConfig().guideEdits);
});

test('RC21 EBUSY during startup preserves the queue through a successful retry', async (t) => {
  const page = await openPage(t, { clientLog: logText(login(), enter('Clearfell')) });
  await rune(page);
  const cfg = page.app.readConfig();
  const open = fs.openSync;
  let busy = true;
  t.mock.method(fs, 'openSync', (file, ...args) => {
    if (file === page.app.logPath && busy) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return open(file, ...args);
  });
  const restarted = await openPage(t, { config: cfg });
  assert.equal(restarted.app.readConfig().guideEdits.session, cfg.guideSession);
  busy = false;
  await restarted.app.logWatcher.refreshNow();
  await restarted.idle();
  assert.equal(restarted.evaluate('getVerisiumProgress().v_ar_blades.status'), 'manual');
});

test('RC21 a fresh log at character select queues checks and a late checkbox IPC follows confirmation', async (t) => {
  const page = await openPage(t, { clientLog: playing() });
  const file = page.app.logPath;
  fs.renameSync(file, file + '.old');
  fs.writeFileSync(file, logText(login()));
  await page.app.logWatcher.refreshNow();
  await page.idle();
  assert.equal(page.evaluate('pendingLogin()'), true);
  await rune(page);
  const held = page.hold('overlay:save-client-config');
  const save = tick(page);
  await logs(page, levelUp('Next', 100));
  await held[0].go();
  await save;
  const cfg = page.app.readConfig();
  assert.deepEqual(cfg.characterProgress.next.checkedRewards, ['a1_crowbell_sp']);
  assert.equal(cfg.verisiumProgressByScope[scope + 'next'].v_ar_blades.status, 'manual');
  assert.ok(!cfg.guideEdits);
});

test('RC21 relogging into Act 1 or a hideout preserves later steps for Next and Back', async (t) => {
  for (const [order, delta, hideout] of [[22, 1, false], [22, 1, true], [31, -1, false]]) {
    const page = await openPage(t, { clientLog: playing(), config: {
      characterProgress: { hero: { questProgressOrder: order, manualStepOrder: order } },
    } });
    await logs(page, login(), enter('Ogham Farmlands'));
    if (hideout) await logs(page, enter('Lush Hideout'));
    assert.equal(pin(page), order);
    await page.evaluate('nudgeQuestStep(' + delta + ')');
    const expected = order === 31 ? 29 : order + delta; // step 30 is a town
    assert.equal(pin(page), expected);
    await logs(page, levelUp('Hero', 45));
    assert.equal(page.app.readConfig().characterProgress.hero.manualStepOrder, expected);
  }
});

test('RC21 later zones supersede an earlier queued Next in both preview and saved progress', async (t) => {
  const page = await openPage(t, { clientLog: playing('The Red Vale') });
  await logs(page, login(), enter('The Red Vale'));
  await next(page);
  await logs(page, enter('Ogham Farmlands'));
  await page.advance(31000);
  await next(page);
  assert.equal(pin(page), 11);
  await logs(page, levelUp('Hero', 45));
  assert.equal(page.app.readConfig().characterProgress.hero.manualStepOrder, 11);
});

test('RC21 pending reward checks are included when replaying Next past Blighted Crypt', async (t) => {
  const page = await openPage(t, { clientLog: playing('The Hallowed Tombs'), config: {
    characterProgress: { hero: { visitedZones: ['Blighted Crypt'], questProgressOrder: 42 } },
  } });
  await logs(page, login(), enter('The Hallowed Tombs'));
  await tick(page, true, 'a5_blighted_spirit');
  await next(page);
  assert.equal(pin(page), 43);
  await logs(page, levelUp('Hero', 45));
  assert.equal(page.app.readConfig().characterProgress.hero.manualStepOrder, 43);
});

test('RC21 party correction honours an untick and routes an in-flight Tome scan to the player', async (t) => {
  const page = await openPage(t, { clientLog: playing() });
  await logs(page, login(), enter('Clearfell'));
  await tick(page);
  await logs(page, levelUp('Friend', 40));
  await tick(page, false);
  await guide(page);
  const held = page.hold('verisium:scan-tome-ocr');
  await page.click('verisium-scan-tome-btn');
  await held[0].answer({ ok: true, matched: [{ id: 'v_a4_vault', name: 'Vault' }] });
  assert.equal(page.app.readConfig().verisiumProgressByScope[scope + 'friend'].v_a4_vault.status, 'verified');
  await page.click('verisium-scan-tome-btn');
  await logs(page, logLine(': Friend has left the area.'));
  await logs(page, levelUp('Hero', 45));
  await held[1].answer({ ok: true, matched: [{ id: 'v_ar_blades', name: 'Blades' }] });
  const cfg = page.app.readConfig();
  assert.ok(!cfg.characterProgress.hero.checkedRewards.includes('a1_crowbell_sp'));
  assert.ok(!cfg.verisiumProgressByScope[scope + 'friend']?.v_ar_blades);
  assert.ok(!cfg.verisiumProgressByScope[scope + 'friend']?.v_a4_vault);
  assert.equal(cfg.verisiumProgressByScope[scope + 'hero'].v_a4_vault.status, 'verified');
  assert.equal(cfg.verisiumProgressByScope[scope + 'hero'].v_ar_blades.status, 'verified');
});

test('RC21 a reroll cannot inherit historical Verisium finds from the older character', async (t) => {
  const page = await openPage(t, { clientLog: playing('Hunting Grounds') + logText(logLine("Farrow: These inscriptions... I've never laid eyes on them before.")) });
  await logs(page, login(), enter('Jungle Ruins'));
  await guide(page);
  await page.click('verisium-scan-log-btn');
  assert.equal(page.evaluate('getVerisiumProgress().v_a1_hunting_grounds.status'), 'auto');
  await logs(page, levelUp('Hero', 2).replace('10:00:00', '10:01:00'));
  assert.equal(page.evaluate('getVerisiumProgress().v_a1_hunting_grounds'), undefined);
  assert.equal(page.evaluate('getVerisiumProgress().v_a3_jungle_ruins.status'), 'visited');
});

test('RC21 scan warnings explain disabled dialogue first and count only accepted finds after confirmation', async (t) => {
  const page = await openPage(t, { clientLog: playing() });
  await logs(page, login(), enter('Clearfell'));
  await guide(page);
  const held = page.hold('verisium:scan-log');
  await page.click('verisium-scan-log-btn');
  await held[0].answer({ ok: true, detected: {}, dialogueLog: { found: true, enabled: false } });
  assert.match(JSON.stringify(page.toasts), /Dialogue Logging is OFF/);
  await page.click('verisium-scan-log-btn');
  await logs(page, levelUp('Next', 40));
  await held[1].answer({ ok: true, historyOwner: 'Hero', history: { v_ar_blades: { status: 'auto' } },
    detected: { v_a4_vault: { status: 'auto' } }, summary: { autoCount: 2 } });
  assert.match(JSON.stringify(page.toasts), /Confirmed 1 Runestones/);
  assert.ok(!page.app.readConfig().verisiumProgressByScope[scope + 'next'].v_ar_blades);
});

test('RC21 an open Guide follows the first imported build without hiding anonymous pending ticks', async (t) => {
  for (const sub of ['buffs', 'verisium']) {
    const page = await openPage(t, { clientLog: logText(login(), enter('Clearfell')) });
    await rune(page);
    await guide(page, sub);
    await page.receive('overlay:pob-imported', { build: savedBuild('Hero') });
    assert.equal(page.evaluate('getLoadedBuildCharacterName()'), 'Hero');
    assert.equal(page.evaluate('getVerisiumProgress().v_ar_blades.status'), 'manual');
    const box = page.all('#guide-accordion input').find((el) => el.type === 'checkbox' && !el.checked);
    box.checked = true;
    box.dispatch('change');
    await page.idle();
    await logs(page, levelUp('Hero', 45));
    const cfg = page.app.readConfig();
    if (sub === 'buffs') assert.ok(cfg.characterProgress.hero.checkedRewards.length);
    else assert.equal(Object.keys(cfg.verisiumProgressByScope[scope + 'hero']).length, 2);
  }
});

test('RC21 Paste Build Code merges offline checks into existing Verisium progress', async (t) => {
  const page = await openPage(t, { config: { verisiumProgressByScope: { [scope + 'hero']: { v_a4_vault: { status: 'verified' } } } } });
  await rune(page);
  await page.receive('overlay:open-drawer', { tab: 'build' });
  await page.click('build-paste-toggle-btn');
  page.app.pobBridge.saveBuild(savedBuild('Hero'));
  await page.type('build-paste-input', pobCode({ name: 'Hero' }));
  await page.click('build-paste-import-btn');
  const map = page.app.readConfig().verisiumProgressByScope;
  assert.equal(map[scope + 'hero'].v_a4_vault.status, 'verified');
  assert.equal(map[scope + 'hero'].v_ar_blades.status, 'manual');
  assert.ok(!map[scope + 'all']);
});

test('RC21 Ask can read a saved personal answer while new notes remain unassigned', async (t) => {
  const page = await openPage(t, { clientLog: playing() });
  await logs(page, login(), enter('Clearfell'));
  const question = 'Where is the rune vendor in town?';
  const entry = { title: question, body: 'The rune vendor in town is at stall seven.', characterName: 'Hero' };
  await page.evaluate("localFetch('/api/kb/publish', { method:'POST', body:" + JSON.stringify(JSON.stringify(entry)) + ' })');
  await page.receive('overlay:open-drawer', { tab: 'ask' });
  await page.type('ask-input', question);
  await page.click('ask-send-btn');
  assert.equal(page.sent('POST /api/ask').at(-1).characterName, '');
  assert.equal(page.sent('POST /api/ask').at(-1).lookupCharacterName, 'Hero');
  assert.match(page.text('ask-last-body'), /stall seven/);
  assert.equal(page.evaluate('state.lastAskQA.characterName'), '');
});

test('RC21 new passives and supports survive an early finite phase beside open entries', () => {
  const early = { id: 'early', level_interval: [1, 30] };
  for (const open of ['always', { id: 'late', level_interval: [31] }]) {
    const before = { passives: [early, open], skills: [{ id: 'spark', support_skills: [early, open] }] };
    const { merged } = mergeAdditionsIntoBuildJson(before, { passives: [{ id: 'new' }], supports: [{ id: 'rapid', target_skill_id: 'spark' }] });
    assert.deepEqual(merged.passives.at(-1).level_interval, [31, 100]);
    assert.deepEqual(merged.skills[0].support_skills.at(-1).level_interval, [31, 100]);
  }
});

test('RC21 XML caps count each socket, anointed passives once, and only unlocked weapon sets', () => {
  const jewel = 'Rarity: MAGIC\nRuby\nImplicits: 0\n+1% to Maximum Fire Resistance';
  const amulet = 'Rarity: RARE\nStorm Star\nStellar Amulet\nImplicits: 1\n{enchant}Allocates Embracing Frost';
  const shield = 'Rarity: RARE\nBright Guard\nOmen Crest Shield\nImplicits: 0\n+3% to Maximum Lightning Resistance';
  const caps = (extra) => {
    const xml = buildXml({ level: 55, config: '<Input name="resistancePenalty" number="-60"/>',
      nodes: [28544, 54447, ...extra], jewels: { 28544: jewel, 54447: jewel }, items: { Amulet: amulet, 'Weapon 2 Set 3': shield },
      groups: [{ gems: ['Spark'], attributes: ' set1="false" set2="false" set3="true"' }] })
      .replace('nodeId="54447" itemId="4"', 'nodeId="54447" itemId="3"')
      .replace('</Build>', ['Fire', 'Cold', 'Lightning'].map((s) => '<PlayerStat stat="' + s + 'Resist" value="62"/>').join('') + '</Build>');
    const build = parsePobXml(xml);
    assert.equal(build.jewels.length, 2);
    const res = getEffectiveActResistances(build);
    return [res.fireRes, res.coldRes, res.lightningRes];
  };
  assert.deepEqual(caps([]), [77, 76, 75]);
  assert.deepEqual(caps([50042, 9928]), [77, 76, 78]);
});

test('RC21 adjacent independent custom resources and defence rolls leave no free slot on a full rare', () => {
  for (const pair of [['+80 to maximum Life', '+70 to maximum Mana'], ['+40 to maximum Energy Shield', '60% increased Energy Shield']]) {
    const ring = ['Rarity: RARE', 'Storm Song', 'Ruby Ring', 'Crafted: true', 'Prefix: A', 'Prefix: B', 'Suffix: C', 'Suffix: D',
      'Implicits: 0', ...pair.map((line) => '{custom}' + line)].join('\n');
    assert.equal(parsePobXml(buildXml({ items: { 'Ring 1': ring } })).equipped['Ring 1'].openSlots, 0);
  }
});

test('RC21 Quick Update retains the Unmodifiable lock without a working engine', async (t) => {
  const page = await openHero(t, { subTab: 'shopper', answers: { 'pob:engine-simulate-whatif': { ok: false } } });
  await page.click('build-quick-slot-toggle-btn');
  await page.choose('build-quick-slot-select', 'Amulet');
  await page.type('build-quick-slot-text', 'Rarity: Rare\nStorm Star\nStellar Amulet\n--------\n+50 to maximum Life\nUnmodifiable');
  await page.click('build-quick-slot-apply-btn');
  const item = page.sent('pob:save-build').at(-1).equipped.Amulet;
  assert.equal(item.unmodifiable, true);
  assert.equal(item.openSlots, 0);
});

test('RC21 changed selections clear both the completed save and skipped selections', async (t) => {
  const lab = { ok: true, socketGroupIndex: 1, nextPassives: [], respecWins: [], ascendancyOrder: [], anointments: [], statWeights: [], jewelPriority: [],
    scenarios: { bossing: { life: 1000, combinedDps: 100 } },
    supportGems: { mainSkill: 'Spark', socketGroupIndex: 1, currentSupports: [],
      availableNow: ['Rapid Casting II', 'Controlled Destruction'].map((name) => ({ name, tier: 2, dpsDeltaPct: 12 })) } };
  const page = await openHero(t, { subTab: 'lab', answers: { 'pob:engine-load': { ok: true }, 'pob:engine-lab-report': lab,
    'pob:export-build-planner': { ok: true, fileName: 'Hero.build', counts: {}, skippedSupportDetails: [{ name: 'Rapid Casting II', reason: 'Already present.' }] } } });
  await page.click('build-lab-refresh-btn');
  const choose = async (index) => {
    const box = page.all('.export-select-chk').filter((el) => el.dataset.expKind === 'supports')[index];
    box.checked = true;
    box.dispatch('change');
    await page.idle();
  };
  await choose(0);
  await page.click('#build-sub-lab .build-export-open-btn');
  for (const change of [() => choose(1), () => page.click('build-exp-clear-btn')]) {
    await page.click('build-exp-save-btn');
    assert.match(page.text('build-exp-status'), /Saved Hero.build/);
    await change();
    assert.doesNotMatch(page.text('build-exp-status'), /Saved/);
    assert.doesNotMatch(page.text('build-exp-skipped'), /Already present/);
  }
});

test('RC21 Shopper totals separate breakdowns, required materials and finished alternatives', () => {
  const fit = (estimatedCost) => {
    const item = { estimatedCost };
    const option = { items: [item, { estimatedCost: '4 ex' }] };
    const plan = { recommendedOption: 'A', shoppingOptions: { A: option } };
    const rates = { exalted: 1, divine: 300 };
    const result = fitPlanToBudget(plan, { budgetCap: parseBudgetToTradeCap('20 ex', 300, rates), currencyRatesMap: rates, divineExaltedRate: 300 });
    return [result.get(item).maxPrice, option.totalEstimatedCost];
  };
  for (const text of ['15 ex total (10 ex for the ring + 5 ex for an omen)', '15 ex (10 ex item + 5 ex essences)', '15 ex (10 ex ring + 5 ex crafting)']) {
    assert.deepEqual(fit(text), [15, 'up to 19 ex'], text);
  }
  assert.equal(fit('18 ex (12 ex purchase + 6 ex omens)')[0], 16);
  assert.equal(fit('10 ex (6 ex Omen + 4 ex runes)')[0], 6);
  for (const extra of ['8 ex for runes', '8 ex if you buy the required Omen to get the finished item']) {
    assert.equal(fit('10 ex base (' + extra + ')')[0], 8);
  }
  assert.match(fit('10 ex (no Omens needed, but requires a Greater Essence of Haste)')[1], /Essence/);
  assert.deepEqual(fit('10 ex base (15 ex if you buy a crafted version)'), [10, 'up to 14 ex']);
});

test('RC21 local discovery and chat honor proxy paths and only fall back on missing routes', async () => {
  for (const [address, prefix] of [['localhost:11434/api/chat/completions', '/api'], ['localhost:8000/openwebui/api', '/openwebui/api'],
    ['localhost:8080/ollama', '/ollama'], ['localhost:8080/ollama/chat/completions', '/ollama'], ['localhost:8000/chat/completions', '/v1']]) {
    const paths = [];
    const opts = { provider: 'ollama', baseUrl: 'http://' + address, model: 'local', fetchImpl: async (url) => {
      const path = new URL(url).pathname;
      paths.push(path);
      if (path === prefix + '/models') return Response.json({ data: [{ id: 'local', capabilities: ['chat'] }] });
      if (path === prefix + '/chat/completions') return Response.json({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] });
      return new Response('404 page not found', { status: 404 });
    } };
    assert.equal((await fetchAvailableModels(opts))[0].id, 'local');
    assert.equal((await callAiProvider(opts)).text, 'OK');
    assert.equal(paths.length, prefix === '/v1' ? 4 : 2);
  }
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return Response.json({ error: 'model "local" not found, try pulling it first' }, { status: 404 });
  };
  await assert.rejects(callAiProvider({ provider: 'ollama', model: 'local', baseUrl: 'http://localhost:11434/chat/completions', fetchImpl }), /try pulling it first/);
  assert.equal(calls, 1);
});

test('RC21 installed Windows Auto-Start retries a failed registration on restart only until successful', async (t) => {
  const app = await startMainApp(t);
  app.electronApp.setLoginItemSettings = () => { throw new Error('busy'); };
  await app.invoke('overlay:save-client-config', { autoStartWithPoe2: true });
  if (process.platform === 'win32') {
    assert.equal(app.readConfig().autoStartPending, true);
    const restart = await startMainApp(t, { config: app.readConfig() });
    await restart.pollFocus();
    assert.equal(restart.loginSettings.length, 1);
    assert.equal(restart.loginSettings[0].openAtLogin, true);
    assert.equal(restart.readConfig().autoStartPending, false);
  }
});

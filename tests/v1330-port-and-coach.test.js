require('./helpers/isolated-env');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { activeRuneItem, getEffectiveActResistances, parsePobXml, normalizeRecommendedMainSkills } = require('../hub/pob-parser');
const { guardCoachStats } = require('../hub/coach-stat-evidence');
const { checkCoachTradeOff, retainCoachPanelEdits } = require('../hub/coach-trade-proof');
const { buildXml } = require('./helpers/pob-build-xml');

const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n');
const app = read('overlay/renderer/app.js');
function appFn(name) {
  const at = app.indexOf('function ' + name + '(');
  assert.ok(at >= 0, name);
  return app.slice(at, app.indexOf('\n}', at) + 2);
}

test('a real Fox Idol and verified Wisdom facts activate only their own Bonded effects', () => {
  const row = { runeSocketNames: ['Fox Idol', 'Hawk Idol', 'Greater Desert Rune'], runes: [
    '{rune}Bonded: +12% to Cold Resistance', '+40 to maximum Mana (bonded)', '{disabled}Bonded: +200 to maximum Life',
  ] };
  for (const prefix of ['', 'Other ']) {
    const name = prefix + 'Idols socketed in this item gain the benefits of their Bonded modifiers';
    const item = activeRuneItem({ ...row, runes: [name, ...row.runes] }, false);
    assert.ok(item.runes.includes('Bonded: +12% to Cold Resistance'));
    assert.doesNotMatch(item.runes.join(' '), /maximum Mana|maximum Life/);
  }
  const gear = { Helmet: { mods: ['{rune}Bonded: +40 to maximum Mana'] },
    'Weapon 1 Swap': { mods: ['+99 to maximum Mana'] } };
  for (const facts of [{ passives: { nodeIds: [42253] } }, { bondedRunesChecked: true, bondedRunesActive: true }]) {
    const data = guardCoachStats({ gear, ...facts });
    assert.match(data.gear.Helmet.mods.join(), /Bonded.*40/);
    assert.equal(data.gear['Weapon 1 Swap'], undefined);
    assert.equal(data.alternateWeaponGear['Weapon 1 Swap'].weaponSetActive, false);
  }
  assert.deepEqual(guardCoachStats({ gear, bondedRunesActive: true }).gear.Helmet.mods, []);
  assert.ok(guardCoachStats({ gear, activeWeaponSet: 2 }).gear['Weapon 1 Swap']);
});

const proofBuild = { characterName: 'Fixture', mainSkillName: 'Lightning Arrow',
  skills: [{ id: 'grp_a8f3', activeSkill: { name: 'Projected Mirage' }, spiritReservation: 30 },
    { id: 'grp_2afe', activeSkill: { name: 'Herald of Ice' }, spiritReservation: 30 }] };

test('trade proof preserves negation/support advice, catches grouped removals and holds only unsafe edits by ID', () => {
  for (const answer of [
    'Dropping Lightning Arrow would be a mistake.', 'Do not remove or replace Lightning Arrow.',
    'It is not worth dropping Herald of Ice.', 'Swap Herald of Ice into weapon set 2.',
    'Replace Lightning Arrow supports with Scattershot.', 'Replace Herald of Ice’s supports.',
    'If you remove Lightning Arrow you lose most damage, so keep it.',
  ]) assert.equal(checkCoachTradeOff({ answer, build: proofBuild }).blocked, false, answer);
  for (const answer of ['Turn Projected Mirage off.', 'Disable Herald of Ice.', 'Get rid of Herald of Ice.']) {
    const check = checkCoachTradeOff({ answer, build: proofBuild });
    assert.ok(check.blocked && check.answer.startsWith(answer), answer);
  }
  assert.deepEqual(checkCoachTradeOff({ answer: 'Remove both Lightning Arrow and Herald of Ice.', build: proofBuild }).targets,
    ['Lightning Arrow', 'Herald of Ice']);
  const safe = { tool: 'update_skill_group', op: 'add_support', group_ref: 'grp_a8f3', gem_name: 'Clarity I' };
  const unsafe = { tool: 'update_skill_group', op: 'remove_group', group_ref: 'grp_a8f3' };
  const panelTurn = { commands: [...Array(12).fill(safe), unsafe] };
  const check = checkCoachTradeOff({ answer: 'Buy better boots.', panelTurn, build: proofBuild });
  assert.equal(check.targets[0], 'Projected Mirage');
  const kept = retainCoachPanelEdits(panelTurn, check, proofBuild);
  assert.equal(kept.commands.length, 12);
  assert.deepEqual(kept.heldSkillEdits, [unsafe]);
  const lone = checkCoachTradeOff({ answer: 'Good gear advice.', changes: [...Array(12).fill({ action: 'add' }),
    { action: 'remove', target: 'Projected Mirage' }], build: proofBuild });
  assert.ok(lone.blocked && lone.answer.startsWith('Good gear advice.'));
});

test('trade proof requires measured mana improvement rather than a merely nonnegative balance', () => {
  const question = 'What if I replace my Projected Mirage with Combat Frenzy to fix mana?';
  const answer = 'Replace Projected Mirage with Combat Frenzy to fix mana.';
  const checkedGemChanges = [{ action: 'swap', gemName: 'Combat Frenzy', replaceGemName: 'Projected Mirage' }];
  for (const [netBefore, netAfter, blocked] of [[40, 0, true], [-35, -5, true], [-3, 0, false]]) {
    const data = { manaSustainDelta: { netBefore, netAfter }, after: { spiritUnreserved: 4 },
      lostSkills: ['Projected Mirage'], remainingSkills: ['Combat Frenzy'],
      removedSkillGroups: [{ skillName: 'Projected Mirage', metricLabel: 'Avg Hit', before: 600 }],
      perSkill: [{ metricLabel: 'DPS', before: 80, after: 70 }], };
    const proof = checkCoachTradeOff({ question, answer, build: proofBuild,
      lookups: [{ tool: 'run_pob_whatif', ok: true, character: 'Fixture', legacyMeasured: true, data, checkedGemChanges }] });
    assert.equal(proof.blocked, blocked);
  }
  assert.equal(checkCoachTradeOff({ question, answer: 'Replace Projected Mirage with Clarity I.', build: proofBuild }).code,
    'SUPPORT_CANNOT_REPLACE_SKILL');
});

test('stopped replies keep full bullets once and never run an unapproved BYOK continuation', async () => {
  const { finishPublicCoachReply, parseStructuredCoachJson } = require('../hub/ai');
  const text = '{"answer":"1. Buy boots\\n2. Cap Fire Resistance\\n3. Replace your am';
  const raw = { text, truncated: true, usageConfirmed: true, stopReason: 'length' };
  let calls = 0;
  const request = async () => { calls++; return { text: '{"answer":"3. Buy a ring\\n4. Inco', truncated: true }; };
  const prefix = '1. Buy boots\n2. Cap Fire Resistance';
  assert.equal(parseStructuredCoachJson((await finishPublicCoachReply(raw, { request })).text).answer, prefix);
  assert.equal(calls, 0);
  const stopped = await finishPublicCoachReply(raw, { allowContinuation: true, request });
  assert.equal(parseStructuredCoachJson(stopped.text).answer, prefix + '\n\n3. Buy a ring');
  assert.equal(calls, 1);
  assert.equal(stopped.truncated, true);
  await finishPublicCoachReply({ ...raw, usageConfirmed: false }, { allowContinuation: true, request });
  assert.equal(calls, 1);
  const long = { text: JSON.stringify({ answer: 'Complete sentence. '.repeat(900) }), truncated: false };
  assert.equal(await finishPublicCoachReply(long), long);
  const lessons = require('../hub/kb').coachLessonsForPrompt();
  for (const text of [/Fox Idol/, /Clarity I/, /mana/i]) assert.match(lessons, text);
});

test('Endgame keeps true overcap and exact skill recommendations do not select lookalikes', () => {
  const fire = { fireRes: 75, fireResMax: 75, fireResOverCap: 25, coldRes: 75, coldResMax: 75, coldResOverCap: 2 };
  const eff = getEffectiveActResistances({ level: 65, furthestAct: 'Endgame', configResistancePenalty: -50, stats: fire });
  assert.deepEqual([eff.actPenalty, eff.fireRes, eff.coldRes], [-60, 75, 67]);
  const pairs = [['Arc', 'Archmage'], ['Tornado Shot', 'Tornado'], ['Detonate', 'Detonate Dead'], ['Barrage', 'Oil Barrage']];
  for (const [off, on] of pairs) {
    const build = { skills: [{ enabled: false, activeSkill: { name: off } }, { enabled: true, activeSkill: { name: on } }] };
    assert.equal(normalizeRecommendedMainSkills([off], build), null);
  }
  const xml = buildXml({ groups: [{ gems: [['Arc', 1, false], ['Spark', 1]] }] });
  assert.equal(parsePobXml(xml).skills[0].activeSkill.name, 'Spark');
});

test('Ask PoB treats a disabled name differently from general damage and average-hit questions', async () => {
  const { askSnapshot } = require('../overlay/ask-pob');
  const saved = { characterName: 'Fixture', rawXml: '<PathOfBuilding2/>', configResistancePenalty: null,
    skills: [{ activeSkill: { name: 'Spark' } }, { enabled: false, activeSkill: { name: 'Arc' } }] };
  const calls = [];
  const ctx = { getConfig: () => ({ askAiUsePob: true }), loadBuild: () => saved, engine: {
    getAvailability: () => ({ available: true }), queryPobData: async (_xml, opts) => {
      calls.push(opts);
      return { ok: true, stats: { combinedDps: 50, averageDamage: 20 } };
    },
  } };
  for (const question of ['How much damage am I doing with Arc?', 'What is my damage per second with Arc?', 'What is my Arc DPS?'])
    assert.deepEqual(await askSnapshot({ question, characterName: 'Fixture' }, ctx), { error: 'unsupported_query' }, question);
  for (const question of ['How much damage am I doing with this build?', 'How much damage am I doing with my staff?',
    'How much damage am I doing with everything?', 'What is my average hit damage?']) {
    const row = await askSnapshot({ question, characterName: 'Fixture' }, ctx);
    assert.equal(row?.combinedDps, 50, question);
  }
  assert.equal(calls.length, 4);
  assert.ok(calls.every(row => row.campaignAct === undefined && row.exactSkill === undefined));
});

test('real local PoB2 refuses disabled lookalikes and reports both duplicate trigger orders', { timeout: 180000 }, async t => {
  const { PatientPob2Engine } = require('./helpers/patient-engine');
  const worker = new PatientPob2Engine();
  if (!worker.getAvailability().available) return t.skip('Local offline PoB2 fixture unavailable.');
  t.after(() => worker.stop());
  for (const [off, on] of [['Arc', 'Archmage'], ['Tornado Shot', 'Tornado'], ['Detonate', 'Detonate Dead'], ['Barrage', 'Oil Barrage']]) {
    const xml = buildXml({ groups: [{ gems: ['Spark'] }, { enabled: false, gems: [off] }, { gems: [on] }] });
    const result = await worker.simulateWhatIf(xml, { selectedSkillGroups: [off] });
    assert.equal(result.ok, false, off + ': ' + JSON.stringify(result));
  }
  for (const duplicates of [[['Cast on Critical', 'Comet'], ['Comet']], [['Comet'], ['Cast on Critical', 'Comet']]]) {
    const xml = buildXml({ groups: [{ gems: [['Spark', 15]] }, ...duplicates.map(gems => ({ gems: gems.map(gem => [gem, 15]) }))],
      items: { 'Body Armour': 'Rarity: RARE\nFixture Robe\nFeathered Robe\nImplicits: 0\n+200 to Spirit' } });
    const res = await worker.simulateWhatIf(xml, { selectedSkillGroups: [1],
      gemChanges: [{ action: 'remove', skillGroupName: 'Cast on Critical', gemName: 'Cast on Critical' }] });
    assert.ok(res.ok, res.error);
    assert.match(res.lostTriggers.join(' '), /Cast on Critical -> Comet/);
    assert.ok(res.removedSkillGroups.some(row => /Comet/i.test(row.skillName) && row.before > 0), JSON.stringify(res.removedSkillGroups));
  }
});

test('Sanctification corrects explicit unique advice and the spoken summary; unmeasured PoB2 claims are not retained', () => {
  const { guardAnswer } = require('../hub/ask-mechanics');
  for (const advice of ['Yes, while Omen of Sanctification is active, use an Exalted Orb on Widowhail.',
    'Yes, with Omen of Sanctification active, use an Exalted Orb on Widowhail.',
    'I recommend using Omen of Sanctification on Widowhail']) {
    const result = guardAnswer({ answer: advice, summary: advice }, 'My Widowhail', 'Rarity: Unique');
    assert.match(result.answer, /Do not use the Omen on Widowhail/);
    assert.match(result.summary, /^Do not use the Omen on Widowhail/);
    assert.doesNotMatch(result.summary, /Exalted Orb/);
    let spoken = '';
    const speak = vm.runInNewContext('(' + appFn('speakAnswer') + ')', {
      state: { clientConfig: { voiceTldrEnabled: true } },
      window: { speechSynthesis: { cancel() {}, speak(utterance) { spoken = utterance.text; } } },
      SpeechSynthesisUtterance: function (text) { this.text = text; },
      stripMarkdownPreview: text => text,
    });
    speak(result.summary, result.answer);
    assert.match(spoken, /^Do not use the Omen on Widowhail/);
    assert.doesNotMatch(spoken, /Exalted Orb/);
  }
  const claimed = 'I ran PoB2 and measured 200 DPS.';
  const checked = guardAnswer({ answer: claimed }, 'What is my DPS?', '', { pobUnavailable: true });
  assert.match(checked.answer, /No Path of Building calculation was run/);
  assert.doesNotMatch(checked.answer, /measured 200 DPS/);
});

test('first-person permanent Fire Resistance requests stay on the offline campaign route', () => {
  const { needsCharacterMath, isGeneralQuestion } = require('../overlay/renderer/ask-routing');
  const { KnowledgeBase } = require('../hub/kb');
  const kb = new KnowledgeBase(path.join(root, 'kb'));
  for (const q of ['How do I get my permanent fire resistance?', 'Where do I get my +10% permanent fire resistance?']) {
    assert.equal(needsCharacterMath(q), false);
    assert.equal(isGeneralQuestion(q), true);
    assert.ok(kb.selectAutoAnswerHits(q).some(row => /Blackjaw/.test(JSON.stringify(row))));
  }
});

test('numeric release paging is checked against the official Public repository; ZIP copies get the portable path', async () => {
  const { resolvePreviousStableRelease, isPortableInstall } = require('../overlay/tray-revert');
  const repo = 'mistapitts/poe2-companion-public', api = 'https://api.github.com/repos/' + repo;
  const installer = 'https://github.com/' + repo + '/releases/download/v1.3.28/PoE2-Companion-Setup.exe';
  for (const [id, selected] of [[341, '1.3.28'], [182, null]]) {
    const urls = [];
    const result = await resolvePreviousStableRelease({ currentVersion: '1.3.30', fetchImpl: async (url, opts) => {
      urls.push(url);
      assert.equal(opts.redirect, 'error');
      assert.equal(opts.credentials, 'omit');
      if (url === api) return Response.json({ id, full_name: repo });
      if (url.endsWith('?per_page=30')) return Response.json([], { headers: {
        link: '<https://api.github.com/repositories/341/releases?per_page=30&page=2>; rel="next"' } });
      assert.equal(url, api + '/releases?per_page=30&page=2');
      return Response.json([{ tag_name: 'v1.3.28', assets: [{ name: 'PoE2-Companion-Setup.exe', browser_download_url: installer }] }]);
    } });
    assert.equal(result?.version || null, selected);
    assert.equal(urls.length, selected ? 3 : 2);
  }
  const fixture = { packaged: true, execPath: 'C:/Fixture/PoE2 Companion.exe' };
  assert.equal(isPortableInstall({ ...fixture, existsSync: () => false }), true);
  assert.equal(isPortableInstall({ ...fixture, existsSync: name => /Uninstall PoE2 Companion.exe$/.test(name) }), false);
});

test('Waystone favorites synchronize rules after translation and refuse to copy more than the stash limit', async () => {
  const state = { regexInc: [], regexExc: [{ label: 'crit', token: 'crit' }] };
  const toasts = [];
  const code = [appFn('buildRegexString'), appFn('splitRegexTokens'),
    app.match(/^const waystoneRegexToken.*$/m)[0], appFn('translateSavedRegex'), appFn('loadSavedRegex'), appFn('canCopyStashRegex')].join('\n');
  const c = vm.createContext({ state, window: {}, $: () => ({ classList: { toggle() {} } }),
    renderRegexOutputAndChips() {}, showToast(title) { toasts.push(title); } });
  vm.runInContext(code, c);
  const copy = c.loadSavedRegex('"!minus maximum|crit"');
  assert.equal(copy, '"!maximum player resistances|crit"');
  assert.equal(Array.from(state.regexExc, row => row.token).join('|'), 'maximum player resistances|crit');
  const tooLong = c.loadSavedRegex('"!minus maximum|' + 'f'.repeat(230) + '"');
  assert.ok(tooLong.length > 250);
  assert.equal(c.canCopyStashRegex(tooLong), false);
  assert.deepEqual(toasts, ['Regex Is Too Long']);
});

test('campaign aggregation carries non-boss ownership through the real Boss Directory', () => {
  const data = require('../kb/campaign_zones.json'), { rewards } = require('../kb/campaign_master_reference.json');
  const window = {};
  vm.runInNewContext(read('overlay/renderer/guide.js'), { window });
  const guide = Object.values(window).find(value => typeof value?.buildBossDirectory === 'function');
  const expand = vm.runInNewContext('(' + appFn('expandCampaignRewards') + ')');
  const zones = expand(data.zones, rewards);
  const bosses = guide.buildBossDirectory(zones).flatMap(group => group.items);
  for (const [name, pattern] of [[/Yama/i, /tattoo|strength|dexterity/i], [/Ekbab/i, /sun clan relic|altar buff/i],
    [/Kabala/i, /relic|altar buff/i], [/Forael/i, /flask|goddess/i]]) {
    const row = bosses.find(boss => name.test(boss.boss));
    assert.ok(row, String(name));
    assert.doesNotMatch(row.drops.join(' '), pattern);
  }
});

test('a duplicated rare cannot be reconstructed as a usable trade comparable', () => {
  const { Poe2TradeClient } = require('../hub/trade');
  const { parsePoe2Item } = require('../hub/item-parser');
  const target = parsePoe2Item('Item Class: Boots\nRarity: Rare\nFixture Trail\nCinched Boots\n--------\nItem Level: 80\n--------\n+20% to Fire Resistance');
  const item = { frameType: 2, name: 'Fixture Walk', baseType: 'Cinched Boots', itemClass: 'Boots', identified: true,
    ilvl: 80, duplicated: true, explicitMods: ['+20% to Fire Resistance'] };
  const entry = { id: 'fixture', item, listing: { price: { amount: 2, currency: 'exalted' } } };
  const ctx = { league: 'Standard', payload: { query: { type: 'Cinched Boots' } } };
  assert.equal(Poe2TradeClient.prototype._mapAutoPriceComparable(entry, target, ctx), null);
});

test('Build Coach sends a wider enforceable limit and distinguishable usage to its Anthropic adapter', async () => {
  const { callAiProvider } = require('../hub/providers');
  const result = await callAiProvider({ provider: 'anthropic', model: 'claude-opus-4-7', apiKey: 'synthetic-only',
    systemPrompt: 'fixture', userPrompt: 'fixture', coachOutput: true,
    fetchImpl: async (url, opts) => {
      assert.equal(new URL(url).hostname, 'api.anthropic.com');
      assert.equal(JSON.parse(opts.body).max_tokens, 32768);
      return Response.json({ content: [{ type: 'text', text: '{"answer":"A complete sentence.' }],
        stop_reason: 'max_tokens', usage: { input_tokens: 18, output_tokens: 93 } });
    } });
  assert.equal(result.truncated, true);
  assert.equal(result.usageConfirmed, true);
  assert.match(result.text, /A complete sentence/);
});

test('the next Public update check clears a withdrawn or obsolete advertised release', async () => {
  const nodes = Object.fromEntries(['zone-update-pill', 'update-banner', 'update-critical-reason'].map(id => [
    id, { hidden: false, classList: { add(name) { if (name === 'hidden') nodes[id].hidden = true; }, remove() {} } },
  ]));
  for (const release of [{ tag_name: 'v1.3.31', withdrawn: true }, { tag_name: 'v1.3.30' }]) {
    const state = { appVersion: '1.3.30', latestRelease: { latestVersion: '1.3.31' }, clientConfig: {} };
    const scripts = appFn('clearPublicUpdateAdvertisement') + '\nasync ' + appFn('checkForPublicUpdates');
    const c = vm.createContext({ state, $: id => nodes[id], fetch: async () => Response.json(release),
      showToast() {}, readAppVersion: async () => true, compareSemverPublic: () => 0, retryLater() {} });
    vm.runInContext(scripts, c);
    await c.checkForPublicUpdates(true);
    assert.equal(state.latestRelease, null);
    assert.ok(Object.values(nodes).every(node => node.hidden));
  }
});

test('Public BYOK Coach keeps the answer and accepts only a comparison bound to its original request', async t => {
  const { createLocalHubServer } = require('../hub/server');
  const { root: testRoot } = require('./helpers/isolated-env');
  const dir = fs.mkdtempSync(path.join(testRoot, 'coach-proof-'));
  const dataDir = path.join(dir, 'hub');
  fs.mkdirSync(dataDir);
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({
    aiMode: 'api', aiProvider: 'gemini', apiKeys: { gemini: 'synthetic-only' }, agentInboxDir: path.join(dir, 'empty-inbox'),
    agentAnswersDir: path.join(dir, 'empty-answers'),
  }));
  const question = 'What if I replace my Herald of Ice with Herald of Thunder to fix mana?';
  const answer = 'Replace Herald of Ice with Herald of Thunder to fix mana. Check your boots too.';
  const gemChanges = [{ action: 'swap', skillGroupName: 'Herald of Ice', replaceGemName: 'Herald of Ice', gemName: 'Herald of Thunder' }];
  const simRequest = { kind: 'whatif', label: 'Measured replacement', gemChanges };
  let sent = 0;
  const { server } = createLocalHubServer({ dataDir, watchAnswers: false, fetchImpl: async (input, opts) => {
    assert.equal(new URL(input).hostname, 'generativelanguage.googleapis.com');
    assert.match(opts.body, /Verified Build Coach Lessons/);
    const reply = sent++ === 0 ? { answer: 'Check the replacement first.', simRequests: [simRequest] } : { answer };
    return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(reply) }] } }],
      usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 30 } });
  } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const build = parsePobXml(buildXml({ groups: [{ gems: ['Spark'] }, { gems: ['Herald of Ice'] }] }), { characterNameHint: 'Fixture' });
  const request = async extra => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/build/chat', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question, build, ...extra }),
    });
    const obj = await response.json();
    assert.equal(response.status, 200, JSON.stringify(obj));
    return obj;
  };
  const initial = await request({});
  assert.ok(initial.simFollowupToken, JSON.stringify(initial));
  const comparison = { label: simRequest.label, kind: 'whatif', ok: true, before: { spiritUnreserved: 22 },
    after: { spiritUnreserved: 22 }, perSkill: [{ metricLabel: 'DPS', before: 120, after: 130 }],
    lostSkills: ['Herald of Ice'], remainingSkills: ['Herald of Thunder'], removedSkillGroups: [{ skillName: 'Herald of Ice', metricLabel: 'DPS', before: 25 }],
    manaSustainDelta: { netBefore: -3, netAfter: 0 } };
  const checked = await request({ simRound: 1, simFollowupToken: initial.simFollowupToken, isSimFollowup: true, simulationResults: [comparison] });
  assert.equal(checked.answer, answer);
  const unbound = await request({ simulationResults: [comparison] });
  assert.ok(unbound.answer.startsWith(answer));
  assert.match(unbound.answer, /Keep Herald of Ice/);
});

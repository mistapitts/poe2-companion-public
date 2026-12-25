require('./helpers/isolated-env');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { buildXml } = require('./helpers/pob-build-xml');
const { root: testRoot } = require('./helpers/isolated-env');
const { parsePobXml, getEffectiveActResistances, summarizeBuildForAi, analyzeBuild } = require('../hub/pob-parser');
const { askSnapshot } = require('../overlay/ask-pob');
const { checkCoachTradeOff } = require('../hub/coach-trade-proof');
const { guardAnswer } = require('../hub/ask-mechanics');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const app = read('overlay/renderer/app.js');
function code(text, a, b) {
  const start = text.indexOf(a), end = text.indexOf(b, start + a.length);
  assert.ok(start >= 0 && end > start, a);
  return text.slice(start, end);
}
const fn = name => code(app, 'function ' + name + '(', '\n}') + '\n}';
const hero = groups => parsePobXml(buildXml({ groups, items: {
  'Body Armour': 'Rarity: RARE\nFixture Robe\nFeathered Robe\nImplicits: 0\n+200 to Spirit',
} }), { characterNameHint: 'Fixture' });
const look = (build, engine) => ({ getConfig: () => ({ askAiUsePob: true }), loadBuild: () => build, engine });
const ask = (question, dep) => askSnapshot({ question, characterName: 'Fixture' }, dep);

test('mirrored and duplicated rares only match the explicit mirrored search', () => {
  const { Poe2TradeClient } = require('../hub/trade');
  const { parsePoe2Item } = require('../hub/item-parser');
  const base = parsePoe2Item('Item Class: Boots\nRarity: Rare\nFixture Trail\nCinched Boots\n--------\nItem Level: 80\n--------\n+20% to Fire Resistance');
  for (const flag of ['mirrored', 'duplicated']) {
    const item = { frameType: 2, name: 'Fixture Walk', baseType: 'Cinched Boots', itemClass: 'Boots', identified: true,
      ilvl: 80, [flag]: true, explicitMods: ['+20% to Fire Resistance'] };
    const entry = { id: 'fixture', item, listing: { price: { amount: 2, currency: 'exalted' } } };
    const map = (targetItem, option) => Poe2TradeClient.prototype._mapAutoPriceComparable(entry, targetItem, {
      league: 'Standard', payload: { query: { type: 'Cinched Boots', filters: { misc_filters: { filters: { mirrored: { option } } } } } },
    });
    assert.ok(map({ ...base, mirrored: true }, 'true'), flag);
    assert.equal(map(base, 'false'), null, flag);
  }
});

test('ordinary Ask stat forms reach PoB2, and named skills never fall back to lookalikes', async () => {
  const build = { characterName: 'Fixture', rawXml: '<PathOfBuilding2/>', skills: [
    { activeSkill: { name: 'Spark' } }, { activeSkill: { name: 'Tornado' } }, { activeSkill: { name: 'Arc' }, enabled: false },
  ] };
  const calls = [];
  const dep = look(build, { getAvailability: () => ({ available: true }), queryPobData: async (_, req) => {
    calls.push(req); return { ok: true, measuredSkill: req.exactSkill, stats: { combinedDps: 100, life: 2000 } };
  } });
  for (const phrase of ['DPS with my current gear', 'DPS using my current gear', 'DPS with my current setup',
    'DPS for mapping', 'DPS for T15 maps', 'DPS for bosses', 'life and dps', 'total fire damage',
    'DPS and average hit', 'average hit and DPS']) {
    assert.equal((await ask('What is my ' + phrase + '?', dep))?.combinedDps, 100, phrase);
    assert.equal(calls.at(-1).exactSkill, undefined);
  }
  for (const tail of ['against bosses', 'right now', 'vs a boss', 'in maps', 'on a boss', 'currently', 'against map bosses right now']) {
    assert.equal((await ask('What is my DPS with Spark ' + tail + '?', dep))?.measuredSkill, 'Spark', tail);
  }
  const count = calls.length;
  for (const phrase of ['on Arc', 'with Tornado Shot', 'with Tornado Shot right now', 'using Arc', 'when using Arc', 'while using Arc']) {
    assert.deepEqual(await ask('What is my DPS ' + phrase + '?', dep), { error: 'unsupported_query' }, phrase);
  }
  assert.equal(calls.length, count);
});

test('real headless PoB2 refuses lookalike gem removals and measures precise trigger losses', { timeout: 180000 }, async t => {
  const { PatientPob2Engine } = require('./helpers/patient-engine');
  const worker = new PatientPob2Engine();
  if (!worker.getAvailability().available) return t.skip('Local offline PoB2 fixture unavailable.');
  t.after(() => worker.stop());
  for (const [wrong, present] of [['Arc', 'Archmage'], ['Barrage', 'Oil Barrage'], ['Detonate', 'Detonate Dead']]) {
    const build = hero([{ gems: [present] }]);
    const res = await worker.simulateWhatIf(build.rawXml, { selectedSkillGroups: [1],
      gemChanges: [{ action: 'remove', skillGroupIndex: 1, gemName: wrong }] });
    assert.ok(!res.ok || (res.unapplied || []).length, wrong + ' ' + JSON.stringify(res));
    assert.ok(!res.lostSkills?.includes(present));
  }
  for (const trigger of ['Cast on Critical', 'Spellslinger']) {
    const multiSpell = trigger === 'Cast on Critical';
    const build = hero([{ gems: [[trigger, 14], ['Comet', 10], ...(multiSpell ? [['Arc', 10]] : [])] },
      ...(!multiSpell ? [{ gems: [['Comet', 6]] }] : [])]);
    if (!multiSpell) build.rawXml = build.rawXml.replace('<Gem nameSpec="Spellslinger"',
      '<Gem gemId="Metadata/Items/Gem/SkillGemSpellslinger" variantId="Spellslinger" nameSpec="Spellslinger"');
    const raised = await worker.simulateWhatIf(build.rawXml, { selectedSkillGroups: [trigger],
      gemChanges: [{ action: 'setLevel', gemName: 'Comet', level: 11, skillGroupIndex: 1 }] });
    assert.ok(raised.ok, raised.error);
    assert.match(raised.perSkill[0].skillName, /Comet/);
    assert.ok(raised.perSkill[0].after > raised.perSkill[0].before, JSON.stringify(raised.perSkill[0]));
    const res = await worker.simulateWhatIf(build.rawXml, { selectedSkillGroups: [trigger],
      gemChanges: [multiSpell ? { action: 'remove', skillGroupIndex: 1, gemName: 'Arc' }
        : { action: 'toggle', skillGroupIndex: 1, enabled: false, gemName: trigger }] });
    assert.ok(res.ok, res.error);
    assert.deepEqual(res.lostTriggers, [trigger + ' -> ' + (multiSpell ? 'Arc' : 'Comet')], JSON.stringify(res.notes));
    const lost = multiSpell ? /Arc/ : /Comet/;
    assert.ok(res.removedSkillGroups.some(row => lost.test(row.skillName) && row.before > 0));
    if (multiSpell) {
      assert.ok(!res.removedSkillGroups.some(row => /Comet/.test(row.skillName)));
      for (const queryType of ['skills', 'stats']) {
        const result = await worker.queryPobData(build.rawXml, { queryType, exactSkill: 'Arc' });
        assert.equal(result.measuredSkill, 'Arc', JSON.stringify(result));
      }
    } else assert.ok(res.remainingSkills.includes('Comet'));
  }
});

test('real Ask PoB resolves skeletal minions by both gem and displayed effect names', { timeout: 180000 }, async t => {
  const { PatientPob2Engine } = require('./helpers/patient-engine');
  const worker = new PatientPob2Engine();
  if (!worker.getAvailability().available) return t.skip('Local offline PoB2 fixture unavailable.');
  t.after(() => worker.stop());
  const names = ['Sniper', 'Arsonist', 'Brute', 'Frost Mage', 'Reaver', 'Storm Mage'].map(s => 'Skeletal ' + s);
  const build = hero(names.map(name => ({ gems: [[name, 10]] })));
  for (const gem of names) for (const name of [gem, gem + ' Minion']) {
    const found = await ask('What is my DPS with ' + name + '?', look(build, worker));
    assert.equal(found?.measuredSkill, gem + ' Minion', name + ' ' + JSON.stringify(found));
  }
});

test('Build Coach rejects lost-trigger proof and catches Archmage without treating gear or gem levels as removals', () => {
  const build = { mainSkillName: 'Arc', characterName: 'Fixture', skills: [
    { activeSkill: { name: 'Archmage' } }, { activeSkill: { name: 'Cast on Critical' }, triggeredSkills: ['Arc', 'Comet'] },
  ] };
  assert.ok(checkCoachTradeOff({ build, answer: 'Drop Archmage to fix mana.' }).blocked);
  for (const answer of ['Replace Arc gem level 18 with level 20.', 'Swap your Arc staff for a Voltaic Staff.', 'Replace Arc quality with 20%.']) {
    assert.equal(checkCoachTradeOff({ build, answer }).blocked, false, answer);
  }
  const question = 'What if I remove Cast on Critical?';
  const answer = 'Remove Cast on Critical. You lose no trigger links.';
  const data = { after: { spiritUnreserved: 20 }, perSkill: [{ metricLabel: 'DPS', before: 100, after: 99 }],
    lostSkills: ['Cast on Critical'], removedSkillGroups: [{ skillName: 'Cast on Critical', metricLabel: 'DPS', before: 100 }] };
  const check = lostTriggers => checkCoachTradeOff({ question, answer, build, lookups: [
    { tool: 'run_pob_whatif', ok: true, legacyMeasured: true, character: 'Fixture',
      checkedGemChanges: [{ action: 'remove', gemName: 'Cast on Critical' }], data: { ...data, lostTriggers } },
  ] });
  assert.equal(check([]).blocked, false);
  assert.equal(check(['Cast on Critical -> Arc']).blocked, true);
});

test('Inbox guards the saved Build Coach reply and can never speak unguarded Ask advice', () => {
  const { AgentInboxManager } = require('../hub/agent-inbox');
  const dir = fs.mkdtempSync(path.join(testRoot, 'pub-inbox-'));
  const inbox = new AgentInboxManager({ inboxDir: path.join(dir, 'inbox'), answersDir: path.join(dir, 'answers'), dataDir: dir });
  const build = inbox.createQuestion({ feature: 'buildCoach', question: 'What should I do about mana?', coachTradeContext: { mainSkillName: 'Projected Mirage' } });
  const bad = inbox.recordAnswer(build.id, { answer: 'Replace Projected Mirage with Clarity I.', saveToKb: false });
  assert.match(bad.answer, /Clarity I is a support gem/);
  assert.match(bad.tldr, /^Keep Projected Mirage/);
  const question = inbox.createQuestion({ feature: 'askAi', question: 'How do I craft this?', itemText: 'Rarity: Unique\nWidowhail' });
  const ugly = 'Use a Divine Orb with the Omen of Sanctification on Widowhail.';
  const answered = inbox.recordAnswer(question.id, { answer: ugly, tldr: ugly, saveToKb: false });
  let spoken;
  const speak = vm.runInNewContext('(' + fn('speakAnswer') + ')', {
    state: { clientConfig: { voiceTldrEnabled: true } }, stripMarkdownPreview: x => x,
    SpeechSynthesisUtterance: function (line) { this.text = line; },
    window: { speechSynthesis: { cancel() {}, speak(row) { spoken = row.text; } } },
  });
  speak(ugly, answered.answer);
  assert.match(spoken, /^Do not use the Omen on Widowhail/);
  assert.equal(spoken, answered.tldr);
});

test('written and spoken Ask guard handles natural advice, decimal claims, and accurate Rare-only guidance', () => {
  for (const text of ['Use a Divine Orb with the Omen of Sanctification on Widowhail.',
    'Yes, you can sanctify Widowhail with the Omen of Sanctification.',
    'I would use the Omen of Sanctification on Widowhail.', "I'd use the Omen of Sanctification on Widowhail.",
    'You could use the Omen of Sanctification on Widowhail.', 'You could try using the Omen of Sanctification on Widowhail.',
    'You can safely use the Omen of Sanctification on Widowhail.', 'Yes, the Omen of Sanctification works on Widowhail.',
    'An Omen of Sanctification works on Widowhail.']) {
    const safe = guardAnswer({ answer: 'Verify the base first.', summary: text }, 'How can I craft this?', 'Rarity: Unique\nWidowhail');
    assert.match(safe.answer, /Do not use the Omen on Widowhail/, text);
    assert.match(safe.summary, /^Do not use the Omen/, text);
  }
  for (const answer of ['Use the Omen of Sanctification on a Rare item. Then use a Divine Orb.',
    'The Omen of Sanctification works on Rare items only.']) {
    const summary = 'Activate it, then use a Divine Orb.';
    assert.deepEqual(guardAnswer({ answer, summary }, 'How do I use the Omen of Sanctification?', ''), { answer, summary });
  }
  const claim = 'I ran PoB2 and measured 123.4 DPS.';
  const safe = guardAnswer({ answer: claim + ' Keep Spark.', summary: claim }, 'What is my DPS?', '', { pobUnavailable: true });
  assert.doesNotMatch(safe.answer, /123\.4/);
  assert.match(safe.summary, /^No Path of Building calculation/);
});

test('Archive uses the campaign location instead of charm choices and routes both resistance phrasings away from Coach', () => {
  const routing = require('../overlay/renderer/ask-routing');
  const kb = new (require('../hub/kb').KnowledgeBase)(path.join(__dirname, '../kb'));
  for (const [q, location] of [['Where does the Sun Clan Relic drop?', /Bone Pits/], ['Where do I find the Kabala Clan Relic?', /Keth/],
    ['Where do I get my permanent +10% fire resistance?', /Blackjaw/], ['Where do I get my +10% permanent fire resistance?', /Blackjaw/]]) {
    assert.match(kb.selectAutoAnswerHits(q).map(hit => hit.body).join('\n'), location, q);
    assert.equal(routing.needsCharacterMath(q), false);
  }
  for (const q of ['How do I get my permanent minions to do more damage?', 'How can I get my 100% permanent uptime on my mana flask?']) {
    assert.equal(routing.isGeneralQuestion(q), false);
    assert.equal(routing.needsCoachAdvice(q), true);
  }
});

test('endgame adjusts a raised saved Fire Resistance without lowering its real maximum', () => {
  for (const level of [65, 66, 72]) {
    const xml = '<PathOfBuilding2><Build level="' + level + '"><PlayerStat stat="FireResist" value="90"/><PlayerStat stat="FireResistOverCap" value="0"/>' +
      '<PlayerStat stat="FireResistMax" value="90"/></Build><Config activeConfigSet="1"><ConfigSet id="1"><Input name="resistancePenalty" number="-50"/></ConfigSet></Config></PathOfBuilding2>';
    const dad = parsePobXml(xml);
    const advisor = read('overlay/renderer/build-advisor.js');
    const project = vm.runInNewContext('(' + code(advisor, 'function currentBuildPayload(', '\n    }') + '\n})', {
      getPobCharLevel: () => level, getResistanceContext: () => ({ act: 0 }), buildPayloadForAi: build => build,
    });
    const actual = project(dad, {});
    const res = getEffectiveActResistances(actual);
    assert.equal(actual.endgameResPenalty, true);
    assert.deepEqual([res.actPenalty, res.fireRes, res.fire.cap], [-60, 80, 90]);
  }
});

test('current and skill-selected weapon sets scope equipment and rune advice', () => {
  const xml = buildXml({ groups: [{ gems: ['Spark'] }, { gems: ['Arc'] }], items: {
    'Weapon 1': 'Rarity: Rare\nFirst Fixture\nWithered Wand\nImplicits: 0\n+100 to maximum Mana',
    'Weapon 1 Swap': 'Rarity: Rare\nSecond Fixture\nWithered Wand\nImplicits: 0\n40% increased Withered Magnitude',
  } }).replace(/(<Skill\b[^>]*)(>)/g, (_, tag, close, offset, whole) =>
    tag + (whole.slice(0, offset).match(/<Skill\b/g)?.length ? ' set1="false" set3="false"' : ' set2="false" set3="false"') + close);
  const build = parsePobXml(xml.replace('<Items ', '<Items weaponSet="2" '), { characterNameHint: 'Fixture' });
  assert.equal(build.activeWeaponSet, 2);
  assert.equal(build.measuredWeaponSet, 1);
  const summary = summarizeBuildForAi(build, analyzeBuild(build), { primarySkills: ['Arc'], selectedSkillGroups: [2] });
  assert.match(summary, /Active Equipped Gear[^]*\[Weapon 1 Swap\][^]*Alternate weapon set[^]*First Fixture/i);
  assert.doesNotMatch(JSON.stringify(analyzeBuild({ ...build, activeWeaponSet: 1 })), /Amplifies your Withered debuff/);
  const third = parsePobXml(buildXml({ nodes: ['50042'], groups: [{ gems: ['Spark'], attributes: ' set1="false" set2="false"' }],
    items: { 'Weapon 1 Set 3': 'Rarity: Rare\nThird Fixture\nWithered Wand\nImplicits: 0\n+120 to maximum Mana' },
  }).replace('<Items ', '<Items weaponSet="3" '));
  assert.equal(third.activeWeaponSet, 3);
  assert.equal(third.measuredWeaponSet, 3);
  assert.equal(third.equipped['Weapon 1 Set 3'].weaponSetActive, true);
});

test('completed advice is recovered after earlier JSON fields and from a specialist if the arbiter fails', async () => {
  const { finishPublicCoachReply, parseStructuredCoachJson, runPublicModelCouncil } = require('../hub/ai');
  const truncated = '{"simRequests":[],"answer":"- First complete bullet\\n- Second complete bullet\\n- Inco';
  const bold = '{"simRequests":[],"answer":"**Use better boots.** Inco';
  for (const [text, answer] of [[truncated, '- First complete bullet\n- Second complete bullet'], [bold, '**Use better boots.**']]) {
    const result = await finishPublicCoachReply({ text, truncated: true });
    assert.deepEqual(parseStructuredCoachJson(result.text).answer, answer);
  }
  const result = await runPublicModelCouncil({ cfg: { apiKeys: { gemini: 'synthetic-only', anthropic: 'synthetic-only' } },
    systemPrompt: 'fixture', userPrompt: 'fixture', slotCount: 2, arbiterSlotIndex: 1, expectJson: true, coachOutput: true,
    slots: [{ provider: 'gemini', model: 'gemini-2.5-flash' }, { provider: 'anthropic', model: 'claude-opus-4-7' }],
    fetchImpl: async url => {
      if (new URL(url).hostname === 'api.anthropic.com') throw new Error('Fixture arbiter failure');
      return Response.json({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: truncated }] } }],
        usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 30 } });
    },
  });
  assert.match(result.text, /Second complete bullet/);
  assert.doesNotMatch(result.text, /Inco/);
});

test('newer withdrawn response wins over an older update check, and favorite deletion picks the canonical record', async () => {
  const node = () => ({ classList: { add() {}, remove() {}, toggle() {} } });
  const state = { appVersion: '1.3.31', latestRelease: { latestVersion: '1.3.32' }, clientConfig: {} };
  let older;
  let calls = 0;
  const ctx = vm.createContext({ state, $: () => node(), showToast() {}, retryLater() {}, readAppVersion: async () => true,
    fetch: () => ++calls === 1 ? new Promise(resolve => { older = resolve; })
      : Promise.resolve(Response.json({ tag_name: 'v1.3.32', name: '[Yanked] Fixture' })),
    compareSemverPublic: () => 1, parseCriticalReleaseMeta: () => ({ critical: false }), escapeHtml: x => x,
    isTrustedPublicReleaseUrl: () => true });
  vm.runInContext(fn('clearPublicUpdateAdvertisement') + '\nasync ' + fn('checkForPublicUpdates'), ctx);
  const first = ctx.checkForPublicUpdates(true);
  await new Promise(resolve => setImmediate(resolve));
  await ctx.checkForPublicUpdates(true);
  older(Response.json({ tag_name: 'v1.3.32', name: 'Old successful response' }));
  await first;
  assert.equal(state.latestRelease, null);

  const saved = [{ name: 'Duplicate', pattern: '!minus maximum' }, { name: 'Duplicate', pattern: '!less arm|break arm' }];
  let written;
  const nodes = new Map(), $ = id => nodes.get(id) || nodes.set(id, { children: [], appendChild(c) { this.children.push(c); }, ...node() }).get(id);
  const v = vm.createContext({ state: { clientConfig: { savedRegexes: saved }, regexInc: [], regexExc: [] }, $,
    window: { POE2_REGEX_CATALOG: [] }, document: { createElement() { const buttons = new Map();
      return { querySelector(key) { return buttons.get(key) || buttons.set(key, {}).get(key); } }; } },
    renderDangerFilterDropdown() {}, renderRegexOutputAndChips() {}, escapeHtml: x => x,
    saveRegexFavorites: value => { written = value; },
  });
  vm.runInContext(code(app, 'function splitRegexTokens(', 'function loadSavedRegex(') + fn('renderRegexCreator'), v);
  v.renderRegexCreator();
  $('regex-saved-list').children[1].querySelector('.regex-saved-remove').onclick();
  assert.deepEqual(Array.from(written), [saved[0]]);
  vm.runInContext([fn('buildRegexString'), fn('loadSavedRegex'), fn('tryAddRegexToken')].join('\n'), v);
  for (const rule of ['less arm|break arm', 'enfeeble|vulner', '(chilled|shocked) g']) {
    const option = { label: rule, token: rule };
    v.window.POE2_REGEX_CATALOG = [{ subgroups: [{ options: [option] }] }];
    v.loadSavedRegex('"!' + rule + '|custom"');
    assert.deepEqual(Array.from(v.state.regexExc, row => row.token), [rule, 'custom']);
    v.tryAddRegexToken('exc', option);
    assert.equal(v.buildRegexString(), '"!custom"');
  }
});

async function fixtureHub(t, opts = {}, settings = {}) {
  const { createLocalHubServer } = require('../hub/server');
  const dir = fs.mkdtempSync(path.join(testRoot, 'pub-rc-'));
  const dataDir = path.join(dir, 'hub');
  fs.mkdirSync(dataDir);
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({
    aiMode: 'agent', agentInboxDir: path.join(dir, 'inbox'), agentAnswersDir: path.join(dir, 'answers'), ...settings,
  }));
  const { server } = createLocalHubServer({ dataDir, watchAnswers: false,
    fetchImpl: async () => assert.fail('No external requests allowed'), ...opts });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return async (route, body) => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + route, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    return result;
  };
}

test('Inbox Ask does not store an unsupported local PoB2 error as measured stats', async t => {
  const post = await fixtureHub(t, { pobService: { askSnapshot: async () => ({ error: 'unsupported_query' }) } });
  const answer = await post('/api/ask', { question: 'What is my DPS on Arc?', characterName: 'Fixture', askAiUsePob: true });
  assert.equal(answer.queuedToInbox, true);
  const saved = JSON.parse(fs.readFileSync(path.join(answer.questionDir, 'question.json'), 'utf8'));
  assert.equal(saved.askPobMeasured, false);
  assert.doesNotMatch(saved.buildCard, /Locally calculated saved-build stats/);
});

test('six valid comparison rows stay aligned when the seventh request produces a skipped row', async t => {
  const question = 'What if I replace my Herald of Ice with Herald of Thunder to fix mana?';
  const answer = 'Replace Herald of Ice with Herald of Thunder to fix mana. Check your boots too.';
  const simRequests = [{ kind: 'whatif', label: 'Measured replacement', gemChanges: [
    { action: 'swap', skillGroupName: 'Herald of Ice', replaceGemName: 'Herald of Ice', gemName: 'Herald of Thunder' },
  ] }, ...[2, 3, 4, 5, 6, 7].map(i => ({ kind: 'whatif', label: 'Extra check ' + i,
    gemChanges: [{ action: 'setLevel', skillGroupName: 'Spark', gemName: 'Spark', level: i }] }))];
  let sent = 0;
  const post = await fixtureHub(t, { fetchImpl: async url => {
    assert.equal(new URL(url).hostname, 'generativelanguage.googleapis.com');
    const response = sent++ === 0 ? { answer: 'Check the swap first.', simRequests } : { answer };
    return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(response) }] } }],
      usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 30 } });
  } }, { aiMode: 'api', aiProvider: 'gemini', apiKeys: { gemini: 'synthetic-only' } });
  const build = hero([{ gems: ['Spark'] }, { gems: ['Herald of Ice'] }]);
  const init = await post('/api/build/chat', { question, build });
  assert.equal(init.simRequests.length, 6);
  assert.equal(init.notRunSims.length, 1);
  const proof = { label: simRequests[0].label, kind: 'whatif', ok: true, before: { spiritUnreserved: 22 },
    after: { spiritUnreserved: 22 }, perSkill: [{ metricLabel: 'DPS', before: 120, after: 130 }],
    lostSkills: ['Herald of Ice'], remainingSkills: ['Herald of Thunder'], removedSkillGroups: [{ skillName: 'Herald of Ice', metricLabel: 'DPS', before: 25 }],
    manaSustainDelta: { netBefore: -3, netAfter: 0 } };
  const results = [proof, ...init.simRequests.slice(1).map(({ label }) => ({ label, kind: 'whatif', ok: false, error: 'Fixture engine failure' })),
    ...init.notRunSims.map(row => ({ ...row, kind: 'whatif', ok: false }))];
  const done = await post('/api/build/chat', { question, build, simRound: 1, isSimFollowup: true,
    simFollowupToken: init.simFollowupToken, simulationResults: results });
  assert.equal(done.answer, answer);
});

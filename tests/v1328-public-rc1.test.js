const isolated = require('./helpers/isolated-env');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { KnowledgeBase } = require('../hub/kb');
const { needsCharacterMath, supportsSnapshot } = require('../overlay/renderer/ask-routing');
const { guardAnswer } = require('../hub/ask-mechanics');
const { askSnapshot, snapshotText } = require('../overlay/ask-pob');
const { parsePobXml, summarizeBuildForAi } = require('../hub/pob-parser');
const { extractEconomicFeatures } = require('../hub/rare-auto-pricer');
const { redactText } = require('../hub/privacy-sanitizer');
const { buildXml } = require('./helpers/pob-build-xml');

test('public patch manifest covers the bundled HF5 mechanics and campaign files without private material', () => {
  const dir = path.resolve(__dirname, '../kb');
  const manifest = require('../kb/manifest.json');
  assert.equal(manifest.patch_tag, '1.0.0c-hf5');
  for (const [name, sha] of Object.entries(manifest.sha256)) {
    const text = fs.readFileSync(path.join(dir, name), 'utf8').replace(/\r\n/g, '\n');
    assert.equal(createHash('sha256').update(text).digest('hex'), sha, name);
    assert.doesNotMatch(text, /\bsqu(?:ad|adron)s?\b|passphrase|cep_gpt2|onrender\.com|[A-Z]:[\\/]Users[\\/]/i);
  }
  const kb = new KnowledgeBase(dir, path.join(os.tmpdir(), 'public-rc1-no-personal-notes.md'));
  assert.ok(kb.search('Temporal Chains').some(x => /Temporal Chains/.test(x.heading)));
  assert.ok(kb.search('How long does Ignite last in Act 3?').some(x => /Ignite/.test(x.heading)));
  assert.ok(kb.listAll().some(x => x.sourceFile === 'poe2_campaign_progression.md'));
});

test('Ask routes personal stats, Temporal Chains and general mechanics correctly', () => {
  for (const question of ['What is my evasion?', 'How much life do I have?', 'What is my Temporal Chains reserved Spirit?']) {
    assert.equal(needsCharacterMath(question), true, question);
    assert.equal(supportsSnapshot(question), true, question);
  }
  assert.equal(supportsSnapshot('How much damage would I gain if I swap my helmet?'), false);
  for (const q of ['How does Temporal Chains slow enemies?', 'Where do I get permanent maximum mana?',
    'Where can I buy a mana flask?', 'How do I dodge the boss damage in act 3?']) assert.equal(needsCharacterMath(q), false, q);
  for (const q of ['What is my cast speed?', 'What is my block chance?', 'What is my Arc DPS?']) assert.equal(supportsSnapshot(q), true, q);
  assert.equal(supportsSnapshot('What is my mana regeneration?'), false);
});

test('Ask preserves ordinary, comparison and already-allocated answers and warns only for the specific risk', async () => {
  const same = (q, answer) => assert.equal(guardAnswer({ answer }, q).answer, answer);
  same('What is gold used for?', 'Refund passive points and buy vendor items.');
  for (const answer of ['You need a build with enough Spirit to reserve Blasphemy.', 'It needs a build with plenty of Spirit.']) {
    assert.equal(guardAnswer({ answer }, 'How does Blasphemy work?', '', { pobUnavailable: true }).answer, answer);
  }
  const list = '1. Get Chaos Inoculation. It sets Life to 1.\n   - Confirm Energy Shield.\n2. I can check it in PoB2.';
  assert.equal(guardAnswer({ answer: list }, 'How does Blasphemy work?', '', { pobUnavailable: true }).answer,
    list + '\n\nNo Path of Building calculation was run for this answer.');
  assert.equal(guardAnswer({ answer: 'Use the Omen.' }, 'Can I use this?', 'Omen of Amelioration').answer, 'Use the Omen.');
  assert.match(guardAnswer({ answer: '**TL;DR:** Use the Omen of Sanctification on Widowhail.' }, 'Can I sanctify Widowhail?').answer, /Do not use the Omen on Widowhail/);
  same('How does Omen of Amelioration work?', 'Use the Omen if you expect to die.');
  same('What are good crit nodes for an Amazon?', 'Critical Strike is one option.');
  assert.match(guardAnswer({ answer: 'You already allocated Critical Strike. Compare the two displays.' },
    'Why is my Amazon crit in PoB different?').answer, /^You already allocated Critical Strike/);
  assert.match(guardAnswer({ answer: 'Remove +5 Strength.' }, 'Can I equip my item that requires 41 Strength?').answer,
    /^Remove \+5 Strength\.[\s\S]+Hold the refund/);
  assert.match(guardAnswer({ answer: 'Use Omen of Sanctification.' }, 'Can I sanctify Widowhail?', 'Rarity: Unique').answer,
    /^Use Omen of Sanctification\.[\s\S]+Do not use/);
  const { answerQuestion } = require('../hub/ai');
  const paid = 'You need a build with enough Spirit to reserve Blasphemy.';
  const out = await answerQuestion({
    question: 'How does Blasphemy work?', kb: new KnowledgeBase(path.resolve(__dirname, '../kb'), path.join(isolated.root, 'unused-notes')),
    cfg: { aiMode: 'api', aiProvider: 'anthropic', apiKeys: { anthropic: 'fixture-not-a-key' }, aiModels: {}, checkLocalKbFirst: false },
    fetchImpl: async () => new Response(JSON.stringify({ content: [{ type: 'text', text: paid }], stop_reason: 'end_turn' })),
  });
  assert.equal(out.answer, paid);
});

test('Ask snapshot is opt-in, disabled by Slim Mode, bound to the named saved build and exports only numbers', async () => {
  let cfg = {};
  const reply = { ok: true, stats: { life: 1234, evasion: 0, combinedDps: 20, primaryMetricLabel: 'Avg Hit', hidden: 'fixture', armour: NaN } };
  let loads = 0, runs = 0;
  let received;
  const env = {
    getConfig: () => cfg,
    loadBuild: name => { loads++; return { characterName: name === 'Example' ? name : 'Another character', rawXml: '<Fixture/>', skills: [{ activeSkill: { name: 'Arc' } }], configResistancePenalty: -60 }; },
    engine: { getAvailability: () => ({ available: true }), queryPobData: async (_xml, opts) => { received = opts; runs++; return reply; } },
  };
  const query = { characterName: 'Example', question: 'How much life do I have?' };
  assert.equal(await askSnapshot(query, env), null);
  cfg = { askAiUsePob: true, slimMode: true };
  assert.equal(await askSnapshot(query, env), null);
  assert.deepEqual([loads, runs], [0, 0]);
  cfg.slimMode = false;
  assert.equal(await askSnapshot({ ...query, characterName: 'Wrong' }, env), null);
  const result = await askSnapshot(query, env);
  assert.deepEqual(result, { life: 1234, evasion: 0, combinedDps: 20, primaryMetricLabel: 'Avg Hit' });
  assert.match(snapshotText(result), /Life: 1234; Evasion: 0; Average hit: 20/);
  assert.deepEqual([loads, runs], [2, 1]);
  const stats = await askSnapshot({ ...query, question: 'What is my Arc DPS?', context: {
    waystoneTier: 't6-10', farmingGoal: 'mapping', campaignAct: 7, liveCharLevel: 65, selectedSkillGroups: [1],
  } }, { ...env, engine: { ...env.engine, queryPobData: async (xml, opts) => {
    await env.engine.queryPobData(xml, opts);
    return { ok: true, measuredSkill: opts.exactSkill, stats: { life: 1234, blockChance: 0, speed: 1.4 } };
  } } });
  assert.deepEqual(received, { characterName: 'Example', queryType: 'stats', waystoneTier: 't6-10', farmingGoal: 'mapping',
    campaignAct: 7, liveCharLevel: 65, selectedSkillGroups: ['Arc'], exactSkill: 'Arc' });
  assert.match(snapshotText(stats), /Skill uses per second: 1\.4; Block chance: 0/);
});

test('Fox activates only another Idol; Voices activates exactly its valid Sinister sockets', () => {
  const armour = 'Rarity: RARE\nTest Armour\nFixture Body\nRune: Fox Idol\nRune: Hawk Idol\nRune: Greater Desert Rune\nImplicits: 4\n{rune}Other Idols socketed in this item gain the benefits of their Bonded modifiers\n{rune}Bonded: +5% to Quality of all Skills\n{rune}Bonded: +12% to Cold Resistance\n{rune}Bonded: +20 to maximum Life and Mana';
  const voices = 'Rarity: UNIQUE\nVoices\nSapphire\nImplicits: 0\nAllocates 2 Sinister Jewel sockets';
  const jewel = 'Rarity: RARE\nTest Jewel\nRuby\nImplicits: 0\n+3% to Fire Resistance';
  const input = { nodes: ['55190'], items: { 'Body Armour': armour }, jewels: { 55190: voices, 62152: jewel, 23960: jewel, 344: jewel } };
  const build = parsePobXml(buildXml(input));
  assert.match(build.equipped['Body Armour'].runes.join(' '), /\+12% to Cold Resistance/);
  assert.doesNotMatch(build.equipped['Body Armour'].runes.join(' '), /Quality|Life and Mana/);
  assert.match(build.equipped['Body Armour'].inactiveRunes.join(' '), /Life and Mana/);
  assert.deepEqual(build.jewels.map(j => j.nodeId).sort(), ['55190', '62152']);
  assert.match(summarizeBuildForAi(build, null), /Tree Jewel 62152/);
  assert.deepEqual(build.emptyJewelSockets, ['26178']);
  assert.deepEqual(parsePobXml(buildXml({ ...input, jewels: { 55190: voices } })).emptyJewelSockets, ['62152', '26178']);
  for (const label of ['Jewel 55190', 'Tree Jewel 55190']) {
    const legacy = parsePobXml(buildXml({ nodes: ['55190'], items: { [label]: jewel } }));
    assert.deepEqual(legacy.jewels.map(({ slot, nodeId }) => [slot, nodeId]), [['Tree Jewel 55190', '55190']]);
  }
});

test('the real Hub answers campaign rewards offline, hides internal citations, and prefers the newer guide', async (t) => {
  const { createLocalHubServer } = require('../hub/server');
  const dataDir = fs.mkdtempSync(path.join(isolated.root, 'rc3-hub-'));
  const bundled = require('../kb/campaign_zones.json');
  fs.writeFileSync(path.join(dataDir, 'campaign_zones_live.json'), JSON.stringify({ ...bundled, updatedAt: '2026-12-24T05:04:00Z', patch_tag: 'older' }));
  const hub = createLocalHubServer({
    dataDir, watchAnswers: false, fetchImpl: async () => { assert.fail('An offline KB answer may not call a provider'); },
    pobService: { askSnapshot: async () => { assert.fail('Campaign facts may not start PoB2'); } },
  });
  await new Promise(resolve => hub.server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { hub.server.closeAllConnections(); hub.server.close(resolve); }));
  const base = 'http://127.0.0.1:' + hub.server.address().port;
  for (const [question, source] of [
    ['Where do I get permanent maximum mana?', /Navali.*Silent Hall/],
    ['Where do I get permanent fire resistance?', /Blackjaw.*10% Fire Resistance/],
    ['What is the base duration of Bleeding?', /8 seconds on monsters and 5 seconds on players/],
    ['What does Embrace the Night do?', /Embrace the Night/],
  ]) {
    const out = await (await fetch(base + '/api/ask', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question, characterName: 'Fixture', askAiUsePob: true }) })).json();
    assert.equal(out.provider, 'local-kb', question);
    assert.match(out.answer, source);
    assert.doesNotMatch(out.answer + '\n' + out.tldr, /Sources:|(?:ggg:feed|pob2:|campaign:kb\/)|\.lua:/i);
  }
  const data = await (await fetch(base + '/api/campaign/zones')).json();
  assert.equal(data.source, 'bundled');
  assert.equal(data.patchTag, '1.0.0c-hf5');
  assert.equal(data.updatedAt, bundled.updatedAt);
  assert.ok(Date.parse(bundled.updatedAt) > Date.parse('2026-12-25T04:20:00Z'));
});

test('a prior guide has one Blind Beast line and a compact Tattoos badge; legacy Waystone filters stay active', async (t) => {
  const { evaluateWaystoneDanger, parsePoe2Item } = require('../hub/item-parser');
  const gameText = 'Item Class: Waystones\nRarity: Rare\nTest Stone\nWaystone (Tier 5)\n--------\n-12% maximum Player Resistances';
  const match = evaluateWaystoneDanger(parsePoe2Item(gameText), ['minus maximum']);
  assert.equal(match.dangerous, true);
  assert.equal(match.matches[0].matchedRule, 'minus maximum');
  const { zones } = require('../kb/campaign_zones.json');
  assert.equal(zones.find(z => z.name === 'Isle of Kin').rewards.filter(r => /Blind Beast/.test(r.target)).length, 1);
  const { openPage } = require('./helpers/renderer-page');
  const page = await openPage(t);
  for (const q of ['Where do I get permanent maximum mana?', 'Where can I buy a mana flask?', 'How do I dodge the boss damage in act 3?']) {
    for (const optedIn of [true, false]) assert.equal(page.evaluate('isCharacterBuildQuestion(' + JSON.stringify(q) + ',' + optedIn + ')'), false, q);
  }
  assert.equal(page.evaluate("isCharacterBuildQuestion('What is my Arc DPS?', false)"), true);
  assert.equal(page.evaluate("isCharacterBuildQuestion('What is my Arc DPS?', true)"), false);
  const summary = page.evaluate("(() => { const el = document.createElement('div'); POE2_GUIDE.renderPoE2GuideTab({ containerEl: el, allZones: state.allCampaignZones, subTab: 'zones', searchQuery: 'Halls of the Dead' }); return [...el.querySelectorAll('summary')].map(s => s.textContent).find(s => s.includes('Halls of the Dead')) || ''; })()");
  assert.match(summary, /Tattoos/);
  assert.doesNotMatch(summary, /Tawhoa gives|change this choice/i);
  assert.ok(summary.length < 100, summary);
});

test('Rare pricing never automatically refills a page of different modification states', async () => {
  const { Poe2TradeClient } = require('../hub/trade');
  const { parsePoe2Item } = require('../hub/item-parser');
  const item = parsePoe2Item('Item Class: Amulets\nRarity: Rare\nFixture Amulet\nGold Amulet\n--------\nItem Level: 80\n--------\n+80 to maximum Life');
  for (const state of ['desecrated', 'fractured', 'sanctified']) {
    const client = new Poe2TradeClient(fs.mkdtempSync(path.join(isolated.root, 'rc3-price-')));
    const ids = Array.from({ length: 20 }, (_, i) => 'fake' + i);
    let pages = 0;
    let searches = 0;
    let filters;
    client._fetchJson = async (url, _options, controls) => {
      if (url.endsWith('/stats')) return { result: [{ id: 'explicit', entries: [{ id: 'explicit.life', text: '+# to maximum Life' }] }] };
      if (url.endsWith('/items')) return { result: [{ id: 'accessory', entries: [{ type: 'Gold Amulet' }] }] };
      if (url.includes('/search/')) { controls?.onAttempt(); searches++; filters = JSON.parse(_options.body).query.filters.misc_filters.filters; return { id: 'proof', result: ids, total: 20 }; }
      assert.match(url, /\/fetch\//);
      pages++;
      const requested = url.split('/fetch/')[1].split('?')[0].split(',');
      assert.ok(requested.length <= 10);
      return { result: requested.map((id, i) => ({
        id, item: { identified: true, frameType: 2, itemClass: 'Amulets', baseType: 'Gold Amulet', ilvl: 80,
          explicitMods: ['+80 to maximum Life'], [state]: true },
        listing: { price: { amount: 10 + i, currency: 'exalted' }, account: { name: 'seller' + i }, fee: 1 },
      })) };
    };
    const priced = await client.autoPriceItem(item, { currencyRates: { exaltedConversionVerified: true, divineExaltedRate: 100, rates: [] } });
    assert.equal(searches, 1, state);
    assert.equal(pages, 1, state);
    assert.deepEqual([filters.fractured_item.option, filters.sanctified.option, filters.desecrated], ['false', 'false', undefined]);
    if (state !== 'desecrated') assert.deepEqual(priced.comparables, [], state);
  }
});

test('redaction hides relocated and network homes without harming OneDrive masking or sibling names', () => {
  const homePaths = ['C:\\Profiles\\QA Workspace', '\\\\Share\\Homes\\Example User'];
  assert.equal(redactText('Open C:\\Profiles\\QA Workspace because it is locked', { homePaths }), 'Open <HOME> because it is locked');
  assert.doesNotMatch(redactText('Open "\\\\Share\\Homes\\Example User\\notes"', { homePaths }), /Share|Example User/);
  const scrubbed = redactText('Kira2 opened OneDrive - Example Organization/data with Kira.', { homePaths, names: ['Kira'] });
  assert.match(scrubbed, /Kira2/);
  assert.doesNotMatch(scrubbed, /Example Organization|\bKira\b/);
});

test('maximum resistance is valued separately from ordinary resistance', () => {
  const items = { rarity: 'Rare', itemClass: 'Body Armours', mods: [
    { text: '+2% to maximum Fire Resistance' }, { text: '+39% to Fire Resistance' },
  ] };
  const features = extractEconomicFeatures(items, { prospective: false });
  assert.ok(features.some(x => x.key.startsWith('maxRes:') && x.value === 2));
  assert.equal(features.find(x => x.key === 'elementalRes').value, 39);
});

test('public headless PoB2 obtains a real saved-build stat without launching its UI', { skip: process.env.POE2_RC1_REAL_POB !== '1' }, async () => {
  const { Pob2HeadlessEngine } = require('../overlay/pob-engine');
  const engine = new Pob2HeadlessEngine();
  const xml = buildXml({ level: 65 });
  try {
    assert.equal(engine.getAvailability().available, true);
    const result = await askSnapshot({ question: 'How much life do I have?', characterName: 'Synthetic Exile' }, {
      getConfig: () => ({ askAiUsePob: true }),
      loadBuild: () => ({ characterName: 'Synthetic Exile', rawXml: xml }),
      engine,
    });
    assert.ok(result && result.life > 0, JSON.stringify(result));
    const mixed = buildXml({ level: 65, groups: [{ gems: [['Spark', 18]] }, { gems: [['Arc', 18]] }] });
    const snapshot = (source, question, context = { waystoneTier: 't6-10', campaignAct: 7, farmingGoal: 'mapping', liveCharLevel: 65 }) =>
      askSnapshot({ question, characterName: 'Synthetic Exile', context }, {
        getConfig: () => ({ askAiUsePob: true }), loadBuild: () => ({ characterName: 'Synthetic Exile', rawXml: source }), engine,
      });
    const arc = await snapshot(mixed, 'What is my Arc DPS?');
    const expected = await engine.queryPobData(mixed, { queryType: 'stats', selectedSkillGroups: ['Arc'], campaignAct: 7,
      waystoneTier: 't6-10', farmingGoal: 'mapping', liveCharLevel: 65 });
    const spark = await snapshot(mixed, 'What is my Spark DPS?');
    assert.equal(arc?.fireRes, -60);
    assert.equal(arc?.combinedDps, expected.stats.combinedDps);
    assert.notEqual(arc?.combinedDps, spark?.combinedDps);
    const burn = buildXml({ groups: [{ gems: [['Incinerate', 18]] }] });
    const burnStats = await snapshot(burn, 'What is my Incinerate DPS?');
    assert.ok(burnStats?.combinedDps > 0, JSON.stringify(burnStats));
    const ring = 'Rarity: RARE\nTesting Ring\nGold Ring\nImplicits: 0\n30% increased Damage';
    const whatIf = await engine.simulateItem(burn, { slot: 'Ring 1', itemText: ring });
    assert.ok(whatIf.ok && whatIf.dpsDeltaPct > 0, JSON.stringify(whatIf));
    const warp = await snapshot(buildXml({ groups: [{ gems: [['Lightning Warp', 18]] }] }), 'What is my Lightning Warp damage?');
    assert.ok(warp?.combinedDps > 0 && warp?.averageDamage > 0, JSON.stringify(warp));
    assert.notEqual(warp?.primaryMetricLabel, 'Avg Hit', JSON.stringify(warp));
    assert.match(snapshotText(warp), /\bDPS:/);
    assert.match(snapshotText(warp), /\bAverage hit:/);
    const jewel = 'Rarity: UNIQUE\nThe Adorned\nDiamond\nLimited to: 1\nImplicits: 0\nCorrupted';
    // Two connected paths from the Sorceress start. PoB drops disconnected allocated nodes.
    const nodes = [44871, 56216, 9485, 60685, 1826, 39037, 11672, 40783, 15358, 10320, 14548, 3443, 55180, 28544,
      4739, 22419, 18407, 47555, 53697, 3041, 19240, 46358, 30979, 44733, 57373, 38300, 39716, 31326, 25970];
    const duplicate = buildXml({ nodes, jewels: { 28544: jewel, 25970: jewel } });
    const warnings = await engine.loadBuildXml(duplicate, 'Synthetic Exile');
    const lab = await engine.runLabReport(duplicate, { includeAnoints: false });
    const simulation = await engine.simulateWhatIf(duplicate, { items: [{ slot: 'Ring 1', itemText: ring }] });
    for (const result of [warnings, lab, simulation]) {
      // RC9 keeps the limit warning visible while withholding the saved item's name.
      assert.ok(result.ok, result.error);
      assert.equal(result.warnings?.[0], 'Jewel or equipment limit exceeded.');
      assert.doesNotMatch(result.warnings.join(' '), /The Adorned/i);
    }
  } finally { await engine.stop(); }
});

test('XML from a damage-over-time skill is not labeled as an average hit', () => {
  const xml = buildXml({ groups: [{ gems: [['Incinerate', 18]] }] })
    .replace('</Build>', '<PlayerStat stat="TotalDotDPS" value="84"/><PlayerStat stat="CombinedAvg" value="112"/></Build>');
  const { stats } = parsePobXml(xml);
  assert.deepEqual([stats.combinedDps, stats.averageHit], [84, 0]);
});

test('polish preserves ordinary comparisons and catches actionable cautions after a semicolon', () => {
  for (const answer of ['Use the Omen of Amelioration, not the Omen of Sanctification.',
    'Use the Omen of Amelioration; avoid the Omen of Sanctification.',
    'Use the Omen of Amelioration because the Omen of Sanctification does not work on Widowhail.']) {
    assert.equal(guardAnswer({ answer }, 'How do I craft my Widowhail?').answer, answer);
  }
  for (const answer of ['Use the Omen of Amelioration; use the Omen of Sanctification on Widowhail.',
    'While the Omen of Amelioration is active, use the Omen of Sanctification on Widowhail.']) {
    assert.match(guardAnswer({ answer }, 'How do I craft my Widowhail?').answer, /Do not use the Omen on Widowhail/);
  }
  assert.match(guardAnswer({ answer: '**Refund +5 Strength**. Keep your armour.' },
    'Can I refund +5 Strength on my build?', '', { refunds: [{ deficit: 5 }] }).answer, /Hold the refund/);
  assert.equal(guardAnswer({ answer: 'I can open PoB2.' }, 'How is my damage?', '', { pobUnavailable: true }).answer,
    'No Path of Building calculation was run for this answer.');
});

test('both Bleeding word orders find the base duration, and player KB rows omit citations', () => {
  const kb = new KnowledgeBase(path.join(__dirname, '../kb'), path.join(isolated.root, 'unused-notes'));
  for (const question of ['What is the base duration of Bleeding?', 'What is the base bleeding duration?']) {
    const hits = kb.selectAutoAnswerHits(question);
    assert.equal(hits[0].heading, 'Bleeding duration and damage');
    assert.match(hits[0].body, /8 seconds[\s\S]*5 seconds/);
  }
  assert.ok(kb.listAll().every(row => !/^\s*Sources:/im.test(row.body)));
});

test('Ask uses the live scenario only as supplied, and never guesses a skill from an ordinary word', async () => {
  const { askSnapshot } = require('../overlay/ask-pob');
  let opts;
  const cfg = { askAiUsePob: true };
  const build = { characterName: 'Fixture Mage', rawXml: '<Fixture/>', configResistancePenalty: -60,
    skills: [{ activeSkill: { name: 'Arc' } }, { enabled: false, activeSkill: { name: 'Spark' } }] };
  const env = { getConfig: () => cfg, loadBuild: () => build, engine: {
    getAvailability: () => ({ available: true }),
    queryPobData: async (_xml, options) => { opts = options; return { ok: true, measuredSkill: options.exactSkill, stats: { combinedDps: 80 } }; },
  } };
  await askSnapshot({ question: 'What is my build DPS?', characterName: build.characterName }, env);
  assert.equal(opts.selectedSkillGroups, undefined);
  assert.equal(opts.campaignAct, undefined, 'an unset imported default is not evidence of Endgame');
  const general = opts;
  assert.deepEqual(await askSnapshot({ question: 'What is my Spark DPS?', characterName: build.characterName }, env), { error: 'unsupported_query' });
  assert.equal(opts, general, 'do not run a calculation for a switched-off skill');
  await askSnapshot({ question: 'How much damage does my Arc do?', characterName: build.characterName }, env);
  assert.deepEqual(opts.selectedSkillGroups, ['Arc']);
});

test('Boss Directory shows the Blind Beast rune, never the unrelated Renly quest reward', () => {
  const zones = require('../kb/campaign_zones.json').zones;
  const isle = zones.find(zone => zone.name === 'Isle of Kin');
  assert.equal(isle.bossTips.dropRewardIds[0], isle.rewards.find(reward => /Blank Greater Rune/.test(reward.reward)).id);
  const renly = zones.find(zone => zone.name === 'Ogham Village').rewards.find(reward => reward.id === 'a1_salvage_bench');
  assert.equal(renly.notFromBoss, true);
});

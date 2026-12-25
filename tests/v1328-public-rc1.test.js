'use strict';

require('./helpers/isolated-env');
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
    assert.doesNotMatch(text, /\bSquad\b|passphrase|cep_gpt2|onrender\.com|[A-Z]:[\\/]Users[\\/]/i);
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
  assert.equal(needsCharacterMath('How does Temporal Chains slow enemies?'), false);
});

test('Ask preserves ordinary, comparison and already-allocated answers and warns only for the specific risk', () => {
  const same = (q, answer) => assert.equal(guardAnswer({ answer }, q).answer, answer);
  same('What is gold used for?', 'Refund passive points and buy vendor items.');
  same('How does Blasphemy work?', 'You need to build around Spirit.');
  same('How does Omen of Amelioration work?', 'Use the Omen if you expect to die.');
  same('What are good crit nodes for an Amazon?', 'Critical Strike is one option.');
  assert.match(guardAnswer({ answer: 'You already allocated Critical Strike. Compare the two displays.' },
    'Why is my Amazon crit in PoB different?').answer, /^You already allocated Critical Strike/);
  assert.match(guardAnswer({ answer: 'Remove +5 Strength.' }, 'Can I equip my item that requires 41 Strength?').answer,
    /^Remove \+5 Strength\.[\s\S]+Hold the refund/);
  assert.match(guardAnswer({ answer: 'Use Omen of Sanctification.' }, 'Can I sanctify Widowhail?', 'Rarity: Unique').answer,
    /^Use Omen of Sanctification\.[\s\S]+Do not use/);
});

test('Ask snapshot is opt-in, disabled by Slim Mode, bound to the named saved build and exports only numbers', async () => {
  let cfg = {};
  const reply = { ok: true, stats: { life: 1234, evasion: 0, combinedDps: 20, primaryMetricLabel: 'Avg Hit', hidden: 'fixture', armour: NaN } };
  let loads = 0, runs = 0;
  const env = {
    getConfig: () => cfg,
    loadBuild: name => { loads++; return { characterName: name === 'Example' ? name : 'Another character', rawXml: '<Fixture/>' }; },
    engine: { getAvailability: () => ({ available: true }), queryPobData: async () => { runs++; return reply; } },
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
});

test('Fox Idol activates other idols on its own item, and Voices sockets are listed', () => {
  const armour = "Rarity: RARE\nTest Armour\nFixture Body\nRune: Fox Idol\nRune: Hawk Idol\nImplicits: 3\n{rune}Other Idols socketed in this item gain the benefits of their Bonded modifiers\n{rune}Bonded: +5% to Quality of all Skills\n{rune}Bonded: +15% to Critical Hit Damage";
  const boots = "Rarity: RARE\nTest Boots\nFixture Boots\nRune: Hawk Idol\nImplicits: 1\n{rune}Bonded: +25% to Critical Hit Damage";
  const voices = "Rarity: UNIQUE\nVoices\nDiamond\nImplicits: 0\nAllocates 3 additional Jewel Sockets";
  const jewel = "Rarity: RARE\nTest Jewel\nRuby\nImplicits: 0\n+3% to Fire Resistance";
  const build = parsePobXml(buildXml({ nodes: ['55190'], items: { 'Body Armour': armour, Boots: boots }, jewels: { 55190: voices, 99991: jewel } }));
  assert.match(build.equipped['Body Armour'].runes.join(' '), /\+15%/);
  assert.doesNotMatch(build.equipped['Body Armour'].runes.join(' '), /\+5%/);
  assert.match(build.equipped['Body Armour'].inactiveRunes.join(' '), /\+5%/);
  assert.equal(build.equipped.Boots.runes.length, 0);
  assert.ok(build.jewels.some(x => x.slot === 'Tree Jewel 99991'));
  assert.match(summarizeBuildForAi(build, null), /Tree Jewel 99991/);
  for (const label of ['Jewel 99991', 'Tree Jewel 99991']) {
    const legacy = parsePobXml(buildXml({ items: { [label]: jewel } }));
    assert.deepEqual(legacy.jewels.map(({ slot, nodeId }) => [slot, nodeId]), [['Tree Jewel 99991', '99991']]);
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
  } finally { engine.stop(); }
});

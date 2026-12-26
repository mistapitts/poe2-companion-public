'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('./helpers/isolated-env');

const { openPage, enter, login, logText, levelUp } = require('./helpers/renderer-page');
async function pressHotkey(page, key) {
  page.app.helper.foreground = 'Path of Exile 2';
  page.app.helper.emit('EVENT|FOREGROUND|');
  await page.app.pollFocus();
  await page.app.hotkeys.get(key)();
  await page.app.sleep(50);
  await page.idle();
}
const layer1 = require('../hub/coach-genius-layer1');
const layer2 = require('../hub/coach-poe2-layer2');
const { guardAnswer } = require('../hub/ask-mechanics');
const { checkCoachTradeOff } = require('../hub/coach-trade-proof');
const { KnowledgeBase } = require('../hub/kb');
const { askSnapshot, skillTarget } = require('../overlay/ask-pob');
const askRouting = require('../overlay/renderer/ask-routing');
const { parseTargetBuildInput } = require('../hub/pob-parser');

const ROOT = path.resolve(__dirname, '..');
const isMinimized = (page) => page.el('widget-zoneGuide').classList.contains('zone-minimized');
const logs = async (page, ...lines) => { await page.app.gameLogs(...lines); await page.idle(); };
const inZones = (name, lvl, ...zones) => ({ clientLog: logText(login(), ...zones.map(enter), levelUp(name, lvl)) });

test('v1.3.37 MIT license files and THIRD_PARTY_NOTICES include coach_pob2_fixes.lua notice', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const changelog = JSON.parse(fs.readFileSync(path.join(ROOT, 'hub/changelog.json'), 'utf8'));
  const notices = fs.readFileSync(path.join(ROOT, 'THIRD_PARTY_NOTICES.txt'), 'utf8');
  const [major,minor,patch] = pkg.version.split('.').map(Number);
  assert.ok(major>1 || major===1 && (minor>3 || minor===3 && patch>=37));
  assert.equal(changelog.latestVersion, pkg.version);
  assert.ok(changelog.releases.some(row=>row.version==='1.3.37'));
  assert.ok(fs.existsSync(path.join(ROOT, 'overlay/pob-headless/coach_pob2_fixes.lua')));
  assert.ok(fs.existsSync(path.join(ROOT, 'overlay/pob-headless/LICENSE_PathOfBuilding.txt')));
  assert.ok(notices.includes('Public Edition '+pkg.version));
  assert.match(notices, /coach_pob2_fixes\.lua/);
  assert.match(notices, /Copyright \(c\) 2016 David Gowor/);
});

test('v1.3.37 Zone Guide dual-context remembered state persists independently without clobbering', async (t) => {
  const page = await openPage(t, { ...inZones('Hero', 15, 'Clearfell') });
  assert.equal(isMinimized(page), false, 'Maps/Campaign default expanded');

  // Entering Town defaults minimized
  await logs(page, enter('Clearfell Encampment'));
  assert.equal(isMinimized(page), true, 'Town defaults minimized');

  // Manually expand in Town -> updates ONLY townMinimized
  await pressHotkey(page, 'Alt+Z');
  assert.equal(isMinimized(page), false);
  let zOpts = page.app.readConfig().zoneGuideOptions;
  assert.equal(zOpts.townMinimized, false);
  assert.equal(zOpts.zoneMinimized, false);

  // Transition back to Campaign zone -> still expanded; minimize in Campaign -> updates ONLY zoneMinimized
  await logs(page, enter('Clearfell'));
  assert.equal(isMinimized(page), false);
  page.el('zone-minimize-btn').dispatch('mousedown', { button: 0, preventDefault() {}, stopPropagation() {} });
  await page.idle();
  assert.equal(isMinimized(page), true);
  zOpts = page.app.readConfig().zoneGuideOptions;
  assert.equal(zOpts.zoneMinimized, true);
  assert.equal(zOpts.townMinimized, false, 'Town preference must remain untouched');

  // Transition back to Town -> restores townMinimized: false!
  await logs(page, enter('Clearfell Encampment'));
  assert.equal(isMinimized(page), false);

  // Temporary autoMinimizeOnPanel must NOT overwrite either saved context preference
  page.receive('overlay:panel-state', { open: true });
  await page.idle();
  page.receive('overlay:panel-state', { open: false });
  await page.idle();
  assert.equal(isMinimized(page), false);
  zOpts = page.app.readConfig().zoneGuideOptions;
  assert.equal(zOpts.townMinimized, false);
  assert.equal(zOpts.zoneMinimized, true);

  // Restart persistence check: reopening with saved config restores both preferences
  const page2 = await openPage(t, {
    ...inZones('Hero', 15, 'Clearfell'),
    config: { zoneGuideOptions: { townMinimized: false, zoneMinimized: true } },
  });
  assert.equal(isMinimized(page2), true, 'Saved campaign state restored on restart');
  await logs(page2, enter('Clearfell Encampment'));
  assert.equal(isMinimized(page2), false, 'Saved town state restored on restart');
});

test('v1.3.37 Layer 1 honest zero reasons, bridge separation, deterministic ordering, and 4-dim defense', () => {
  // Layer 1 file itself must remain game-agnostic (no PoE 2 ascendancy/skill/item names)
  const l1Src = fs.readFileSync(path.join(ROOT, 'hub/coach-genius-layer1.js'), 'utf8');
  assert.doesNotMatch(l1Src, /\b(?:Stormweaver|Chronomancer|Widowhail|Arc|Comet|Spark|Spirit Walker)\b/);

  const part = layer1.partitionRespecAndQuietPassives([
    { id: '1', name: 'Bridge Node', points: 10, dpsLossPct: 89, ehpLossPct: 20, valuePerPoint: 0.1 },
    { id: '2', name: 'State Node', points: 1, dpsLossPct: 0, ehpLossPct: 0, stateSwitch: 'conditionMoving', stateLabel: 'Are you always moving?', stateDpsLossPct: 8 },
    { id: '3', name: 'Unread Node', points: 1, dpsLossPct: 0, ehpLossPct: 0, unreadLine: 'Some unread mod' },
    { id: '4', name: 'Defense Node', points: 1, dpsLossPct: 0, ehpLossPct: 0, movedOtherEffects: ['LifeRegenRecovery'] },
    { id: '5', name: 'Stack Node', points: 1, dpsLossPct: 0, ehpLossPct: 0, inStack: true },
    { id: '6', name: 'Mystery Zero', points: 1, dpsLossPct: 0, ehpLossPct: 0, valuePerPoint: 0 },
  ], 5.0);

  // Critical Done Gate: NONE of the protected reasons or bridges appear in respecWins!
  assert.deepEqual(part.respecWins.map((r) => r.name), ['Mystery Zero']);
  assert.equal(part.respecWins[0].needsPlayerConfirmation, true);
  assert.deepEqual(part.bridgeNodes.map((r) => r.name), ['Bridge Node']);
  assert.equal(part.bridgeNodes[0].isBridge, true);
  assert.equal(part.bridgeNodes[0].disconnectsBranch, true);
  assert.equal(part.bridgeNodes[0].zeroReason, 'stack_or_location');

  // Deterministic zero-tie ordering
  const order1 = layer1.partitionRespecAndQuietPassives([
    { id: 'a', name: 'Zeta', points: 1, dpsLossPct: 0, ehpLossPct: 0 },
    { id: 'b', name: 'Alpha', points: 1, dpsLossPct: 0, ehpLossPct: 0 },
  ], 0).explainedQuietPassives.map((r) => r.name);
  assert.deepEqual(order1, ['Alpha', 'Zeta']);

  // 4-dimension defense diagnosis catches dodge vs max-hit gap
  const diag = layer1.diagnoseFourDimensionDefense({
    totalEhp: 50930,
    maxHit: { physical: 2334, fire: 9500, cold: 9500, lightning: 9500, chaos: 4000 },
    avoidance: { meleeEvadeChance: 82, totalHitsSurvived: 14, damagingHitsSurvived: 1.5 },
    recovery: { lifeRegen: 0 },
    control: { stunAvoidChance: 0, freezeAvoidChance: 0 },
  });
  assert.equal(diag.weakestDamageType, 'Physical');
  assert.equal(diag.weakestMaxHit, 2334);
  assert.equal(diag.dodgeVsMaxHitGap, true);
  assert.ok(diag.findings.length >= 2);
});

test('v1.3.37 Layer 2 ships all 252 PoE 2 1.0 changed passives, switch map, and stack detection', () => {
  assert.equal(layer2.POE2_CHANGED_PASSIVES_252.length, 252);
  const changed = layer2.findChangedPassives(['Adaptive Skin', 'Acceleration', 'Not A Real Node']);
  assert.equal(changed.length, 2);
  assert.equal(layer2.describeSwitchForPoe2('conditionShapeshifted')?.mechanic, 'Shapeshifting');
  const stacks = layer2.detectActiveStacks(['20% increased Skill Effect Duration', '15% increased Duration', '10% increased Curse effect']);
  assert.ok(stacks.some((s) => s.id === 'duration' && s.count === 2));
});

test('v1.3.37 Public RC3 polish: ask routing, disabled comma guard, Set 3 pair preservation, Sanctification, Must Keep, Clan Relics, abort signal', async () => {
  // critical strike chance in ask-routing
  assert.equal(askRouting.supportsSnapshot('What is my critical strike chance?'), true);

  // Disabled named-skill guard with commas + weapon-set-prefixed crit chance
  const testBuild = {
    characterName: 'Hero',
    rawXml: '<PathOfBuilding2/>',
    skills: [
      { index: 1, enabled: false, activeSkill: { name: 'Arc', enabled: false }, gems: [{ name: 'Arc', isSupport: false, enabled: false }] },
      { index: 2, enabled: true, weaponSets: [1, 2], activeSkill: { name: 'Comet', enabled: true }, gems: [{ name: 'Comet', isSupport: false, enabled: true }] },
    ],
  };
  for (const q of ['What is my DPS in endgame maps, with Arc?', 'What is my DPS in a full party with Arc?', 'What is my DPS in maps, using Arc?']) {
    const t = skillTarget(testBuild, q);
    assert.equal(t.explicit, true, q);
    assert.equal(t.name, undefined, q);
  }
  const pairTarget = skillTarget({
    ...testBuild,
    skills: [
      { index: 1, enabled: true, weaponSets: [1], activeSkill: { name: 'Arc', enabled: true }, gems: [{ name: 'Arc', isSupport: false, enabled: true }] },
      { index: 2, enabled: true, weaponSets: [2], activeSkill: { name: 'Comet', enabled: true }, gems: [{ name: 'Comet', isSupport: false, enabled: true }] },
    ],
  }, 'What is my weapon set 2 crit chance with Arc and Comet?');
  assert.equal(pairTarget.requestedSet, 2);
  assert.deepEqual(pairTarget.names, ['Arc', 'Comet']);

  // Two-skill comparison preserves available skill when the other fails worker filtering
  const snap = await askSnapshot({
    question: 'What is my DPS with Arc and Comet on weapon set 2?',
    characterName: 'Hero',
  }, {
    getConfig: () => ({ askAiUsePob: true, slimMode: false }),
    loadBuild: () => ({
      characterName: 'Hero',
      rawXml: '<PathOfBuilding2/>',
      skills: [
        { index: 1, enabled: true, weaponSets: [1, 2], activeSkill: { name: 'Arc', enabled: true }, gems: [{ name: 'Arc', isSupport: false, enabled: true }] },
        { index: 2, enabled: true, weaponSets: [1, 2], activeSkill: { name: 'Comet', enabled: true }, gems: [{ name: 'Comet', isSupport: false, enabled: true }] },
      ],
    }),
    engine: {
      getAvailability: () => ({ available: true }),
      queryPobData: async (_xml, opts) => {
        if (opts.exactSkill === 'Arc') return { ok: false, error: 'not on set' };
        return { ok: true, measuredSkill: 'Comet', activeWeaponSet: 2, weaponSetApplied: true, stats: { combinedDps: 1234, primaryMetricLabel: 'DPS' } };
      },
    },
  });
  assert.ok(snap.perSkill.some((s) => s.skillName === 'Comet' && s.dps === 1234));
  assert.ok(snap.perSkill.some((s) => s.skillName === 'Arc' && /not enabled on weapon set 2/i.test(s.unavailableReason)));

  // Sanctification edge phrasings
  const checkSanc = (summary) => guardAnswer(
    { summary, answer: summary },
    'Does Omen of Sanctification work on Widowhail?',
    'Rarity: Unique\nWidowhail',
  ).summary;
  assert.match(checkSanc('This omen applies to Rares and Uniques.'), /Do not use the Omen on Widowhail/);
  assert.match(checkSanc('It also works on Uniques.'), /Do not use the Omen on Widowhail/);
  assert.match(checkSanc('Yes, it will work on Widowhail.'), /Do not use the Omen on Widowhail/);
  assert.doesNotMatch(
    guardAnswer(
      { summary: 'Use the Omen of Sanctification on Rare items — not on Uniques.', answer: 'Use the Omen of Sanctification on Rare items — not on Uniques.' },
      'What does Omen of Sanctification work on?',
      '',
    ).summary,
    /Do not use the Omen/,
  );

  // Must Keep phrasings
  const mem = "Must keep: I'd like to keep Arc, Sniper's Mark - bossing, Orb of Storms—for clear, my Spark";
  for (const skill of ['Arc', "Sniper's Mark", 'Orb of Storms', 'Spark']) {
    const chk = checkCoachTradeOff({
      answer: `You should drop ${skill}.`,
      question: 'How do I get more DPS?',
      memory: mem,
      build: { mainSkillName: 'Spark' },
    });
    assert.equal(chk.blocked, true, skill);
    assert.match(chk.caveat, /Must Keep list/i, `${skill}: ${chk.caveat}`);
  }

  // Plural Clan Relic offline answers
  const kb = new KnowledgeBase(path.join(ROOT, 'kb'));
  const hit1 = kb.selectAutoAnswerHits('Where are the two Clan Relics in Act 2?');
  const hit2 = kb.selectAutoAnswerHits('Where are both Clan Relics?');
  assert.ok(hit1.length > 0 && /Keth/i.test(hit1[0].body) && /Bone Pits/i.test(hit1[0].body));
  assert.ok(hit2.length > 0 && /Keth/i.test(hit2[0].body) && /Bone Pits/i.test(hit2[0].body));

  // parseTargetBuildInput respects pre-aborted signal
  const ctrl = new AbortController();
  ctrl.abort();
  await assert.rejects(() => parseTargetBuildInput('https://pobb.in/abc123', { signal: ctrl.signal }));
});

test('v1.3.37 RC2 regressions: Layer 2 ignores unallocated nextPassives, comma-after-DPS, Sanctification, Must Keep, Clan Relics, notices generator', () => {
  // Opus P3-2 + Astra P2-3: Layer 2 MUST NOT report unallocated nextPassives as present/active stacks
  const l2Lines = layer2.summarizeLayer2Context({
    build: { passiveNodes: ['12345', '67890'] },
    lab: {
      nextPassives: [
        { name: 'Blessing of the Moon', stats: ['20% increased Skill Effect Duration'] },
        { name: 'Bond of the Viper', stats: ['15% increased Duration'] },
      ],
      allocatedPassives: [],
      respecWins: [],
      explainedQuietPassives: [],
      bridgeNodes: [],
    },
  }).join('\n');
  assert.doesNotMatch(l2Lines, /Blessing of the Moon|Bond of the Viper|Patch-Changed|Active Multi-Source Stacks/);

  // Opus P3-3 + Astra P2-6: commas directly after DPS / right now
  const disabledArcBuild = {
    characterName: 'Hero',
    rawXml: '<PathOfBuilding2/>',
    skills: [
      { index: 1, enabled: false, activeSkill: { name: 'Arc', enabled: false }, gems: [{ name: 'Arc', isSupport: false, enabled: false }] },
      { index: 2, enabled: true, activeSkill: { name: 'Spark', enabled: true }, gems: [{ name: 'Spark', isSupport: false, enabled: true }] },
    ],
  };
  for (const q of [
    'What is my DPS, in maps, with Arc?',
    'What is my DPS, with Arc?',
    'What is my DPS right now, with Arc?',
  ]) {
    const t = skillTarget(disabledArcBuild, q);
    assert.equal(t.explicit, true, q);
    assert.equal(t.name, undefined, q);
  }

  // Opus P3-1 + Astra P2-8: Sanctification applies-to edge cases
  assert.match(
    guardAnswer(
      { summary: 'Yes, it will apply to Widowhail.', answer: 'Yes, it will apply to Widowhail.' },
      'Does Omen of Sanctification work on Widowhail?',
      'Rarity: Unique\nWidowhail',
    ).summary,
    /Do not use the Omen on Widowhail/,
  );
  for (const safeLine of [
    'The omen applies to Rare items, not Uniques.',
    'It applies to Rares — not to Uniques.',
    'The Omen of Sanctification applies to your next Divine Orb.',
  ]) {
    assert.doesNotMatch(
      guardAnswer(
        { summary: safeLine, answer: safeLine },
        'What does Omen of Sanctification work on?',
        '',
      ).summary,
      /Do not use the Omen/,
      safeLine,
    );
  }

  // Astra P3-11: Must Keep repeated possessive after em-dash
  const mkPoss = checkCoachTradeOff({
    answer: 'You should drop Arc.',
    question: 'How do I get more DPS?',
    memory: 'Must keep: my Arc — my main skill',
    build: { mainSkillName: 'Spark' },
  });
  assert.equal(mkPoss.blocked, true);
  assert.match(mkPoss.caveat, /Must Keep list/i);

  // Astra P3-12: Ordinary plural Clan Relic questions without "both"
  const kb = new KnowledgeBase(path.join(ROOT, 'kb'));
  for (const q of ['Where are the Clan Relics?', 'Where do I find the Clan Relics?', 'Where do I place the Clan Relics?']) {
    const hits = kb.selectAutoAnswerHits(q);
    assert.ok(hits.length > 0, `expected offline hit for: ${q}`);
  }

  // Astra P3-13: scripts/generate-third-party-notices.js preserves coach_pob2_fixes.lua MIT notice
  const genSrc = fs.readFileSync(path.join(ROOT, 'scripts/generate-third-party-notices.js'), 'utf8');
  assert.match(genSrc, /coach_pob2_fixes\.lua/);
  assert.match(genSrc, /LICENSE_PathOfBuilding\.txt/);
});

test('v1.3.37 RC2 Astra P3-10: unavailable Set 3 fallback reports actual measuredWeaponSet on unavailable pair skill', async () => {
  const snap = await askSnapshot({
    question: 'What is my DPS with Comet and Spark on weapon set 3?',
    characterName: 'Hero',
  }, {
    getConfig: () => ({ askAiUsePob: true, slimMode: false }),
    loadBuild: () => ({
      characterName: 'Hero',
      rawXml: '<PathOfBuilding2/>',
      skills: [
        { index: 1, enabled: true, weaponSets: [1, 2, 3], activeSkill: { name: 'Comet', enabled: true }, gems: [{ name: 'Comet', isSupport: false, enabled: true }] },
        { index: 2, enabled: true, weaponSets: [1, 3], activeSkill: { name: 'Spark', enabled: true }, gems: [{ name: 'Spark', isSupport: false, enabled: true }] },
      ],
    }),
    engine: {
      getAvailability: () => ({ available: true }),
      queryPobData: async (_xml, opts) => {
        if (opts.exactSkill === 'Comet') return { ok: true, measuredSkill: 'Comet', activeWeaponSet: 2, weaponSetApplied: false, stats: { combinedDps: 648.6, primaryMetricLabel: 'DPS' } };
        return { ok: false, error: 'not enabled on set 2' };
      },
    },
  });
  assert.ok(snap.perSkill.some((s) => s.skillName === 'Comet' && s.dps === 648.6));
  const sparkEntry = snap.perSkill.find((s) => s.skillName === 'Spark');
  assert.ok(sparkEntry && /not enabled on weapon set 2/i.test(sparkEntry.unavailableReason), JSON.stringify(sparkEntry));
});

test('v1.3.37 RC2 showAverage rate-based DPS vs Flameblast Avg Hit contract', () => {
  const luaSrc = fs.readFileSync(path.join(ROOT, 'overlay/pob-headless/pob_worker.lua'), 'utf8');
  const m = /local function extractSkillScore\(out, showsAverage\)[\s\S]*?return \{ rawDps = rawDps, rawAvg = rawAvg, averageMode = averageMode \}\s*end/.exec(luaSrc);
  assert.ok(m, 'extractSkillScore found in pob_worker.lua');
  const body = m[0];
  assert.match(body, /local rateDps = hitDps \+ dot/);
  assert.match(body, /rateDps >= 1\.0 and num\(values\.Speed, 0\) >= 0\.001/);
  assert.match(body, /return rateDps, \(hit > 0 and hit or combinedAvg\), false/);
  assert.match(body, /return 0, \(hit > 0 and hit or combinedAvg\), true/);

  // Simulate exact branch logic for both cases requested in RC2 spec
  const evalRead = (values, averageMode) => {
    const num = (v, fb = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : fb);
    const combined = num(values.CombinedDPS, 0);
    const combinedAvg = num(values.CombinedAvg, 0);
    let hit = Math.max(num(values.AverageDamage, 0), averageMode ? combinedAvg : 0);
    if (hit <= 0) hit = num(values.AverageHit, 0);
    const hitDps = num(values.TotalDPS, 0);
    const dot = num(values.TotalDotDPS, 0);
    if (averageMode) {
      const rateDps = hitDps + dot;
      if (rateDps >= 1.0 && num(values.Speed, 0) >= 0.001) {
        return { rawDps: rateDps, rawAvg: hit > 0 ? hit : combinedAvg, averageMode: false };
      }
      return { rawDps: 0, rawAvg: hit > 0 ? hit : combinedAvg, averageMode: true };
    }
    const dps = combined > 0 ? Math.max(combined, dot) : hitDps + dot;
    return dps >= 1.0
      ? { rawDps: dps, rawAvg: hit, averageMode: false }
      : { rawDps: 0, rawAvg: hit > 0 ? hit : combinedAvg, averageMode: true };
  };

  // Case 1: Lightning Warp / cast-speed-scaled showAverage skill
  const lw = evalRead({ TotalDPS: 911.3, Speed: 1.5, AverageDamage: 574.2 }, true);
  assert.deepEqual(lw, { rawDps: 911.3, rawAvg: 574.2, averageMode: false });

  // Case 2: Flameblast / zero-rate showAverage skill (CombinedDPS aliases AverageDamage)
  const fb = evalRead({ TotalDPS: 0, CombinedDPS: 550.4, CombinedAvg: 731.4, AverageDamage: 550.4, Speed: 0 }, true);
  assert.deepEqual(fb, { rawDps: 0, rawAvg: 731.4, averageMode: true });
});

test('v1.3.37 RC3 regressions: Sanctification Divine Orb + Widowhail, comma general/pair queries, Layer 2 dedup, Hideout zoneMinimized safety', () => {
  // Opus P3-1 + Astra P2-9
  assert.match(
    guardAnswer(
      { summary: 'Yes, it will apply to your next Divine Orb on Widowhail.', answer: 'Yes, it will apply to your next Divine Orb on Widowhail.' },
      'Does Omen of Sanctification work on Widowhail?',
      'Rarity: Unique\nWidowhail',
    ).summary,
    /Do not use the Omen on Widowhail/,
  );

  // Opus P3-3 + Astra P3-16
  const b = {
    characterName: 'Hero',
    rawXml: '<PathOfBuilding2/>',
    skills: [
      { index: 1, enabled: true, weaponSets: [1, 2], activeSkill: { name: 'Spark', enabled: true }, gems: [{ name: 'Spark', isSupport: false, enabled: true }] },
      { index: 2, enabled: true, weaponSets: [1, 2], activeSkill: { name: 'Comet', enabled: true }, gems: [{ name: 'Comet', isSupport: false, enabled: true }] },
    ],
  };
  assert.equal(skillTarget(b, 'What is my DPS, with all buffs?').explicit, false);
  assert.equal(skillTarget(b, 'What is my DPS, when shocked?').explicit, false);
  const pairQ = skillTarget(b, 'What is my DPS, with Spark and Comet on weapon set 2?');
  assert.equal(pairQ.requestedSet, 2);
  assert.deepEqual(pairQ.names, ['Spark', 'Comet']);

  // Astra P3-10: Layer 2 deduplicates a single bridge appearing in multiple arrays
  const dedupLines = layer2.summarizeLayer2Context({
    lab: {
      allocatedPassives: [{ name: 'One Bridge', stats: ['10% increased Duration'] }],
      explainedQuietPassives: [{ name: 'One Bridge', stats: ['10% increased Duration'] }],
      bridgeNodes: [{ name: 'One Bridge', stats: ['10% increased Duration'] }],
    },
  }).join('\n');
  assert.doesNotMatch(dedupLines, /Active Multi-Source Stacks/);

  // Opus P3-1 (RC4 + RC5): Divine Orb non-item "normal" phrases stay quiet; real "normal bow" still warns
  for (const okLine of [
    'The Omen of Sanctification applies to your next Divine Orb on a Rare item and replaces the normal reroll.',
    'The Omen of Sanctification applies to your next Divine Orb and changes the normal outcome.',
    'The Omen of Sanctification applies to your next Divine Orb instead of a normal Divine Orb.',
  ]) {
    assert.doesNotMatch(guardAnswer({ summary: okLine, answer: okLine }, 'What does Omen of Sanctification do?', '').summary, /Do not use the Omen/, okLine);
  }
  assert.match(
    guardAnswer(
      { summary: 'The Omen of Sanctification applies to your next Divine Orb on a normal bow.', answer: 'The Omen of Sanctification applies to your next Divine Orb on a normal bow.' },
      'Can I use Omen of Sanctification on a normal bow?',
      'Rarity: Normal\nCrude Bow',
    ).summary,
    /Do not use the Omen/,
  );

  // Astra P2-7 + RC4 Opus P2-1: authoritative areaCode wins over Hideout name; no areaCode falls back to Hideout name
  const appSrc = fs.readFileSync(path.join(ROOT, 'overlay/renderer/app.js'), 'utf8');
  assert.match(appSrc, /safety\?\.hasAreaCode\) return safety\.inSafeZone;\s*if \(\/\\bhideout\\b\/i\.test\(zone \|\| ''\)\) return true;/);

  // Opus P3-4 + Astra P3-12: metricLabel used in server.js describePassive and build-advisor.js Best Next Moves
  const srvSrc = fs.readFileSync(path.join(ROOT, 'hub/server.js'), 'utf8');
  const advSrc = fs.readFileSync(path.join(ROOT, 'overlay/renderer/build-advisor.js'), 'utf8');
  assert.match(srvSrc, /row\.metricLabel === 'Avg Hit' \? 'Avg Hit' : 'DPS'/);
  assert.match(advSrc, /nextPassives\[0\]\.metricLabel === 'Avg Hit' \? 'Avg Hit' : 'DPS'/);

  // Opus P2-1/P2-2 + Astra P2-1/P3-11/P3-14 + RC4 trigger mainActiveSkill checks in pob_worker.lua
  const luaSrc = fs.readFileSync(path.join(ROOT, 'overlay/pob-headless/pob_worker.lua'), 'utf8');
  assert.match(luaSrc, /local function selectedSkillShowAverage\(\)/);
  assert.match(luaSrc, /mainSocketGroup = sc\.gIdx/);
  assert.match(luaSrc, /sc\.grp\.mainActiveSkill = sc\.mainActiveSkill/);
  assert.match(luaSrc, /ChaosMaximumHitTaken/);
  assert.match(luaSrc, /ascendancy = node\.ascendancyName or ""/);
});

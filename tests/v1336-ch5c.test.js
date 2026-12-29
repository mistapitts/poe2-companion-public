'use strict';
require('./helpers/isolated-env');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const { askSnapshot, snapshotText, skillTarget } = require('../overlay/ask-pob');
const { findOpenGamePanel, detectPoe2LeftPanelFromOcrText, detectPoe2PausedFromOcrText } = require('../overlay/pause-guard');
const { Pob2Bridge } = require('../overlay/pob-bridge');
const { checkCoachTradeOff } = require('../hub/coach-trade-proof');
const { guardAnswer } = require('../hub/ask-mechanics');
const { KnowledgeBase } = require('../hub/kb');
const { PatientPob2Engine } = require('./helpers/patient-engine');
const { createFakeHelper, createFakeClipboard } = require('./helpers/main-app');

// ---------------------------------------------------------------------------
// 1. Ask PoB weapon-set guards, two-skill metrics & disabled-skill context
// ---------------------------------------------------------------------------

test('Ch5C-2: askSnapshot guards unavailable weapon set 3, set-locked single skills, and two-skill weapon-set availability', async () => {
  const build = {
    characterName: 'SetHero',
    rawXml: '<PathOfBuilding2/>',
    skills: [
      { index: 1, enabled: true, weaponSets: [1], activeSkill: { name: 'Spark', enabled: true }, gems: [{ name: 'Spark', isSupport: false, enabled: true }] },
      { index: 2, enabled: true, weaponSets: [2], activeSkill: { name: 'Arc', enabled: true }, gems: [{ name: 'Arc', isSupport: false, enabled: true }] },
      { index: 3, enabled: true, weaponSets: [1, 2, 3], activeSkill: { name: 'Comet', enabled: true }, gems: [{ name: 'Comet', isSupport: false, enabled: true }] },
    ],
  };
  const calls = [];
  const deps = {
    getConfig: () => ({ askAiUsePob: true, slimMode: false }),
    loadBuild: () => build,
    getBuildSettings: () => ({}),
    engine: {
      getAvailability: () => ({ available: true }),
      queryPobData: async (_xml, opts) => {
        calls.push(opts);
        if (opts.weaponSet === 3) {
          return {
            ok: true,
            measuredSkill: opts.exactSkill || 'Comet',
            activeWeaponSet: 1,
            weaponSetCount: 2,
            weaponSetApplied: false,
            stats: { combinedDps: 324.3, speed: 1.4, averageDamage: 231.6, critChance: 28.5 },
          };
        }
        if (opts.exactSkill === 'Spark') return { ok: true, measuredSkill: 'Spark', activeWeaponSet: 1, weaponSetApplied: opts.weaponSet ? true : undefined, stats: { combinedDps: 123.7, speed: 2.5, averageDamage: 49.5, critChance: 22.0 } };
        if (opts.exactSkill === 'Arc') return { ok: true, measuredSkill: 'Arc', activeWeaponSet: opts.weaponSet || 2, weaponSetApplied: opts.weaponSet ? true : undefined, stats: { combinedDps: 427.3, speed: 1.8, averageDamage: 237.4, critChance: 34.0 } };
        if (opts.exactSkill === 'Comet') return { ok: true, measuredSkill: 'Comet', activeWeaponSet: opts.weaponSet || 1, weaponSetApplied: opts.weaponSet ? true : undefined, stats: { combinedDps: opts.weaponSet === 2 ? 648.6 : 324.3, speed: 1.2, averageDamage: 540.5, critChance: 42.5 } };
        return { ok: true, activeWeaponSet: 1, stats: { combinedDps: 123.7 } };
      },
    },
  };

  // Opus RC3 P3-2: Spark locked to Set 1 asked on Set 2 must NOT pass weaponSet: 2 or claim saved setup mislabeled
  const sparkSet2 = await askSnapshot({ question: 'What is my Spark DPS with weapon set 2?', characterName: 'SetHero' }, deps);
  assert.equal(calls.at(-1).weaponSet, undefined);
  assert.equal(sparkSet2.activeWeaponSet, undefined);
  assert.equal(sparkSet2.weaponSetApplied, false);
  assert.equal(sparkSet2.requestedWeaponSet, 2);
  assert.match(sparkSet2.scenarioNote, /saved setup numbers/i);

  // Astra RC3 P2-2: Two-skill weapon-set comparison must NOT query Spark (locked to Set 1) on Set 2
  const beforePair = calls.length;
  const pairSet2 = await askSnapshot({ question: 'What is my DPS from Spark and Comet on weapon set 2?', characterName: 'SetHero' }, deps);
  assert.equal(calls.length, beforePair + 1);
  assert.equal(calls.at(-1).exactSkill, 'Comet');
  assert.deepEqual(pairSet2.perSkill, [
    { skillName: 'Comet', metricLabel: 'DPS', dps: 648.6 },
    { skillName: 'Spark', unavailableReason: 'not enabled on weapon set 2' },
  ]);
  assert.equal(snapshotText(pairSet2), 'Comet DPS: 648.6; Spark: not enabled on weapon set 2 (weapon set 2)');

  // Astra RC3 P2-3: Unavailable weapon set 3 must NEVER set activeWeaponSet: 3
  const set3 = await askSnapshot({ question: 'What is my Comet DPS with weapon set 3?', characterName: 'SetHero' }, deps);
  assert.equal(set3.activeWeaponSet, undefined);
  assert.equal(set3.measuredWeaponSet, 1);
  assert.equal(set3.weaponSetApplied, false);
  assert.match(set3.scenarioNote, /Weapon set 3 is not available/i);
  assert.match(snapshotText(set3), /Weapon set 3 is not available.*weapon set 1/i);
  assert.doesNotMatch(snapshotText(set3), /Weapon set: 3/i);

  // Astra RC2 P2-4: Two-skill non-DPS metric preservation (cast speed, average hit, crit chance)
  // A locked set is different from a disabled gem on a usable set. Let the
  // worker choose between duplicate skills using the saved weapon set.
  const locked={...build,weaponSetCount:2,activeWeaponSet:2,skills:[1,2].map(index=>({
    index,enabled:true,weaponSets:[String(index)],activeSkill:{name:'Arc',enabled:true},
  }))};
  const fallback=await askSnapshot({question:'What is my Arc DPS on weapon set 3?',characterName:'SetHero'},{
    ...deps,loadBuild:()=>locked,engine:{...deps.engine,queryPobData:async (_xml,opts)=>{
      assert.equal(opts.weaponSet,3);
      return {ok:true,measuredSkill:'Arc',activeWeaponSet:1,measuredWeaponSet:'2',weaponSetCount:2,
        weaponSetApplied:false,stats:{combinedDps:427.3}};
    }},
  });
  assert.equal(fallback.weaponSetApplied,false);
  assert.equal(fallback.measuredWeaponSet,2);
  assert.equal(fallback.activeWeaponSet,undefined);

  const castPair = await askSnapshot({ question: 'What is my cast speed with Spark and Comet?', characterName: 'SetHero' }, deps);
  assert.equal(snapshotText(castPair), 'Spark Skill uses per second: 2.5; Comet Skill uses per second: 1.2');

  const avgPair = await askSnapshot({ question: 'What is my average hit with Spark and Comet?', characterName: 'SetHero' }, deps);
  assert.equal(snapshotText(avgPair), 'Spark Average hit: 49.5; Comet Average hit: 540.5');

  const critPair = await askSnapshot({ question: 'What is my crit chance with Spark and Comet?', characterName: 'SetHero' }, deps);
  assert.equal(snapshotText(critPair), 'Spark Critical hit chance: 22; Comet Critical hit chance: 42.5');
});

test('Ch5C-2 (Astra RC3 P2-4): Disabled named-skill context phrases return unsupported_query instead of substituting Spark', async () => {
  const build = {
    characterName: 'CtxHero',
    rawXml: '<PathOfBuilding2/>',
    skills: [
      { index: 1, enabled: true, activeSkill: { name: 'Spark', enabled: true }, gems: [{ name: 'Spark', isSupport: false, enabled: true }] },
      { index: 2, enabled: true, activeSkill: { name: 'Arc', enabled: false }, gems: [{ name: 'Arc', isSupport: false, enabled: false }] },
    ],
  };
  let engineCalled = false;
  const deps = {
    getConfig: () => ({ askAiUsePob: true, slimMode: false }),
    loadBuild: () => build,
    getBuildSettings: () => ({}),
    engine: {
      getAvailability: () => ({ available: true }),
      queryPobData: async () => { engineCalled = true; return { ok: true, stats: { combinedDps: 123.7 } }; },
    },
  };

  for (const question of [
    'What is my DPS in my party with Arc?',
    'What is my DPS in endgame maps with Arc?',
    'What is my DPS while solo with Arc on weapon set 2?',
    'What is my DPS with weapon set 2, using Arc?',
  ]) {
    const tgt = skillTarget(build, question);
    assert.equal(tgt.explicit, true, `expected explicit target for: ${question}`);
    assert.equal(tgt.name, undefined, `expected disabled Arc to yield undefined name for: ${question}`);
    const snap = await askSnapshot({ question, characterName: 'CtxHero' }, deps);
    assert.deepEqual(snap, { error: 'unsupported_query' }, `expected unsupported_query for: ${question}`);
  }
  assert.equal(engineCalled, false);
});

// ---------------------------------------------------------------------------
// 2. Auto-Pause spatial chat filtering & stale-open openGen guard
// ---------------------------------------------------------------------------

test('Ch5C-2 (Astra RC3 P2-6): findOpenGamePanel ignores STASH / INVENTORY / SELL ITEMS inside bottom-left chat region', () => {
  const imageSize = { width: 1920, height: 1080 };
  const chatOcr = {
    imageSize,
    text: 'STASH\nINVENTORY\nSELL ITEMS',
    lines: [
      { text: 'STASH', bounds: { x: 340, y: 598, width: 90, height: 22 } },
      { text: 'INVENTORY', bounds: { x: 340, y: 654, width: 120, height: 22 } },
      { text: 'SELL ITEMS', bounds: { x: 340, y: 710, width: 120, height: 22 } },
    ],
  };
  assert.equal(findOpenGamePanel(chatOcr, { imageSize }), null);
  assert.equal(detectPoe2LeftPanelFromOcrText(chatOcr, { imageSize }).open, false);
  assert.equal(detectPoe2PausedFromOcrText(chatOcr, { imageSize }).paused, false);

  // Genuine top-left STASH panel header outside chat region MUST still be detected.
  const realStashOcr = {
    imageSize,
    text: 'STASH',
    lines: [{ text: 'STASH', bounds: { x: 180, y: 92, width: 90, height: 26 } }],
  };
  assert.equal(findOpenGamePanel(realStashOcr, { imageSize }), 'STASH');
  assert.equal(detectPoe2LeftPanelFromOcrText(realStashOcr, { imageSize }).open, true);

  // Verify main.js passes ocrResult + opts to findOpenGamePanel and guards delayed opens with myOpenGen !== overlayOpenGen.
  const mainSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'main.js'), 'utf8');
  assert.match(mainSrc, /findOpenGamePanel\(ocrResult,\s*opts\)/);
  assert.match(mainSrc, /function openDrawerWithGen\(tab\)/);
  assert.match(mainSrc, /myOpenGen\s*!==\s*overlayOpenGen/);
  assert.match(mainSrc, /pobBridge\.saveCharacterMemoryAsync/);
});

// ---------------------------------------------------------------------------
// 3. Non-blocking async MEMORY_BUSY lock contention
// ---------------------------------------------------------------------------

test('Ch5C-2 (Astra RC3 P3-10): saveCharacterMemoryAsync retries MEMORY_BUSY without freezing the event loop', { timeout: 15000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-v1336-async-lock-'));
  try {
    const bridge = new Pob2Bridge({ userDataDir: dir });
    fs.mkdirSync(bridge.buildsDir, { recursive: true });
    const lockPath = path.join(bridge.buildsDir, '.coach-memory.lock');
    fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, token: 'busy-token', createdAt: Date.now() }), 'utf8');

    let timerLatencyMs = Infinity;
    const t0 = Date.now();
    const timerPromise = new Promise((resolve) => {
      setTimeout(() => {
        timerLatencyMs = Date.now() - t0;
        resolve();
      }, 10);
    });

    let caughtErr = null;
    const savePromise = bridge.saveCharacterMemoryAsync('AsyncHero', { coreProfile: { mustKeep: 'Arc' } }).catch((err) => {
      caughtErr = err;
    });

    await timerPromise;
    assert.ok(timerLatencyMs < 250, `expected 10ms timer to fire promptly during MEMORY_BUSY contention, got ${timerLatencyMs}ms`);
    await savePromise;
    assert.equal(caughtErr?.code, 'MEMORY_BUSY');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 4. Must Keep, Sanctification & Clan Relic precision
// ---------------------------------------------------------------------------

test('Ch5C-2: Must Keep handles natural, possessive stat, and dash-reason phrases with empty build.skills', () => {
  const cases = [
    { mustKeep: 'keep my Arc', remove: 'Arc' },
    { mustKeep: 'I really want to keep Arc', remove: 'Arc' },
    { mustKeep: "I want to keep using my Sniper's Mark for bosses", remove: "Sniper's Mark" },
    { mustKeep: "Sniper's Mark's uptime", remove: "Sniper's Mark" },
    { mustKeep: "Sniper's Mark damage", remove: "Sniper's Mark" },
    { mustKeep: "Sniper's Mark's effect", remove: "Sniper's Mark" },
    { mustKeep: "Sniper's Mark - for bosses", remove: "Sniper's Mark" },
    { mustKeep: 'Arc - for clear', remove: 'Arc' },
  ];
  for (const { mustKeep, remove } of cases) {
    const res = checkCoachTradeOff({
      question: 'How can I improve my build?',
      answer: `Remove ${remove} from your setup.`,
      memory: `Player Goals:\nMust keep: ${mustKeep}\nQuestion: How can I improve my build?`,
      build: { skills: [] },
    });
    assert.equal(res.blocked, true, `expected PROTECTED_SKILL for "${mustKeep}" removing "${remove}", got ${JSON.stringify(res)}`);
    assert.equal(res.code, 'PROTECTED_SKILL');
    assert.match(res.caveat, new RegExp(remove.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&'), 'i'));
    assert.match(res.caveat, /Must Keep/i);
  }
});

test('Ch5C-2: Sanctification warns on plural Unique / Widowhail contradictions and stays quiet on explicit exclusions', () => {
  const q = 'Can I use Omen of Sanctification on my Unique bow?';
  const itemText = 'Rarity: Unique\nWidowhail\nCrude Bow';

  for (const bad of [
    'this omen works on Rares and Uniques',
    'Unique items are ineligible, but it works on Rare bows and Widowhail.',
    'Unique items cannot be sanctified, but use the Omen on Widowhail.',
  ]) {
    const res = guardAnswer({ answer: bad, summary: bad }, q, itemText);
    assert.match(res.answer, /Do not use the Omen/i, `expected warning for: ${bad}`);
    assert.match(res.summary, /Do not use the Omen/i, `expected guarded summary for: ${bad}`);
  }

  for (const good of [
    'You cannot use it on your Unique bow, but this omen works on Rare items, not Unique ones.',
    'Unique items are not eligible, but this omen works on any Rare item, not on Unique items.',
    'Unique items are out, but this omen works on Rare items, both armour and weapons.',
    'Unique items are ineligible, but both Rare rings and Rare amulets are valid.',
  ]) {
    const res = guardAnswer({ answer: good, summary: good }, q, itemText);
    assert.doesNotMatch(res.answer, /Do not use the Omen/i, `did NOT expect warning for: ${good}`);
    assert.equal(res.summary, good, `summary should stay intact for: ${good}`);
  }
});

test('Ch5C-2 (Astra RC3 P3-11): Offline Clan Relic acquisition answers include Keth, Bone Pits, and Medallion Altar', () => {
  const kb = new KnowledgeBase(path.join(ROOT, 'kb'));
  const both = kb.selectAutoAnswerHits('How do I get both Clan Relics for Ancient Vows?');
  assert.ok(both.length >= 1, 'expected hit for both Clan Relics');
  assert.match(both[0].body, /Keth/i);
  assert.match(both[0].body, /Bone Pits/i);
  assert.match(both[0].body, /Medallion Altar/i);

  for (const q of ['How to get a Sun Clan Relic?', 'How to get Sun Clan Relic?']) {
    const hits = kb.selectAutoAnswerHits(q);
    assert.ok(hits.length >= 1, `expected hit for: ${q}`);
    assert.match(hits[0].body, /Bone Pits/i);
  }
});

// ---------------------------------------------------------------------------
// 5. Fake-helper fidelity (Astra RC3 P3-12)
// ---------------------------------------------------------------------------

test('Ch5C-2 (Astra RC3 P3-12): fake CAPTURE_PAUSE_OCR rejects mismatched foreground identity and encodes OCR_EMPTY natively', async () => {
  const clipboard = createFakeClipboard();
  const helper = createFakeHelper(clipboard);
  helper.replies.OCR_FILE = 'OCR_EMPTY';

  const wrongId = await helper.replies.CAPTURE_PAUSE_OCR('999:888');
  assert.equal(wrongId, 'NOT_POE2_FOREGROUND');

  const emptyRes = await helper.replies.CAPTURE_PAUSE_OCR('100:200');
  assert.equal(emptyRes, 'CAPTURE_OCR_EMPTY|100:200|1920x1080');
});

// ---------------------------------------------------------------------------
// 6. Upgrade Shopper Effort Parity & Cancel Button
// ---------------------------------------------------------------------------

test('Ch5C-2: Upgrade Shopper effort exposes Medium (Faster) and Extra High (Higher Precision) and wires Cancel end-to-end', () => {
  const html = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'index.html'), 'utf8');
  assert.match(html, /id="ai-ov-upgradeShopper-effort"[\s\S]*?<option value="medium">Medium \(Faster\)<\/option>/);
  assert.match(html, /id="ai-ov-upgradeShopper-effort"[\s\S]*?<option value="xhigh">Extra High \(Higher Precision\)<\/option>/);
  assert.match(html, /id="build-cancel-plan-btn"[^>]*class="[^"]*hidden/);

  const advisor = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'build-advisor.js'), 'utf8');
  assert.match(advisor, /id="build-shopper-cancel-btn"/);
  assert.match(advisor, /id="shopper-generating-banner-text"/);
  assert.match(advisor, /function handleCancelShopper\(\)/);
  assert.match(advisor, /stopListingChecks\(\);/);
  assert.match(advisor, /Upgrade Shopper cancelled\./);
  assert.match(advisor, /abortBuildRequests\('\/api\/build\/advise',\s*'\/api\/trade\/fetch-more'\)/);
  assert.match(advisor, /const previousGoal = bState\.playstyle\.farmingGoal;\s*const playstyle = \{\};/);
  assert.match(advisor, /bState\.pendingManualPrefs = \{\};/);

  const server = fs.readFileSync(path.join(ROOT, 'hub', 'server.js'), 'utf8');
  assert.match(server, /parseTargetBuildInput\(targetBuildInput(?:,\s*\{\s*signal\s*\})?\)[\s\S]{0,120}signal\.throwIfAborted\(\)/);
  assert.match(server, /callAiProvider\(\{[\s\S]{0,400}signal,[\s\S]{0,60}signal\.throwIfAborted\(\)/);
  assert.match(server, /if \(signal\.aborted\) return;\s*res\.json\(\{\s*ok:\s*true,\s*mode:\s*'byok-build-advisor'/);
});

// ---------------------------------------------------------------------------
// 7. RC2 Regression Tests (ordering, Set 3 consistency, Sanctification)
// ---------------------------------------------------------------------------

test('Ch5C-2 RC2: saveCharacterMemoryAsync serializes concurrent saves per character in submission order', { timeout: 10000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-v1336-async-order-'));
  try {
    const bridge = new Pob2Bridge({ userDataDir: dir });
    const p1 = bridge.saveCharacterMemoryAsync('OrderHero', { playstyle: { farmingGoal: 'mapping', buttonComfort: 'chill' } });
    const p2 = bridge.saveCharacterMemoryAsync('OrderHero', { playstyle: { farmingGoal: 'bossing' } });
    const p3 = bridge.saveCharacterMemoryAsync('OrderHero', { playstyle: { waystoneTier: 't16+' } });
    await Promise.all([p1, p2, p3]);
    const loaded = bridge.loadCharacterMemory('OrderHero');
    assert.equal(loaded.playstyle.farmingGoal, 'bossing');
    assert.equal(loaded.playstyle.buttonComfort, 'chill');
    assert.equal(loaded.playstyle.waystoneTier, 't16+');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Ch5C-2 RC2: unavailable Set 3 keeps two-skill fallback consistent with measuredWeaponSet', async () => {
  const build = {
    characterName: 'Set3PairHero',
    rawXml: '<PathOfBuilding2/>',
    skills: [
      { index: 1, enabled: true, weaponSets: [1, 3], activeSkill: { name: 'Spark', enabled: true }, gems: [{ name: 'Spark', isSupport: false, enabled: true }] },
      { index: 2, enabled: true, weaponSets: [1, 2, 3], activeSkill: { name: 'Comet', enabled: true }, gems: [{ name: 'Comet', isSupport: false, enabled: true }] },
    ],
  };
  const deps = {
    getConfig: () => ({ askAiUsePob: true, slimMode: false }),
    loadBuild: () => build,
    getBuildSettings: () => ({}),
    engine: {
      getAvailability: () => ({ available: true }),
      queryPobData: async (_xml, opts) => ({
        ok: true,
        measuredSkill: opts.exactSkill,
        activeWeaponSet: 2,
        weaponSetCount: 2,
        weaponSetApplied: false,
        stats: { combinedDps: opts.exactSkill === 'Comet' ? 648.6 : 123.7 },
      }),
    },
  };
  const res = await askSnapshot({ question: 'What is my DPS from Spark and Comet on weapon set 3?', characterName: 'Set3PairHero' }, deps);
  assert.equal(res.weaponSetApplied, false);
  assert.equal(res.measuredWeaponSet, 2);
  assert.equal(snapshotText(res), 'Spark: not enabled on weapon set 2; Comet DPS: 648.6 (Weapon set 3 is not available on this build; showing weapon set 2 numbers.)');
});

test('Ch5C-2 RC2: Sanctification catches pronoun-led positive claims and stays quiet on Rare-only exclusions', () => {
  const q = 'Can I use Omen of Sanctification on my Unique bow?';
  const itemText = 'Rarity: Unique\nWidowhail\nCrude Bow';

  for (const bad of [
    'It works on Widowhail.',
    'It works on Rares and Uniques.',
  ]) {
    const res = guardAnswer({ answer: bad, summary: bad }, q, itemText);
    assert.match(res.answer, /Do not use the Omen/i, `expected warning for: ${bad}`);
    assert.match(res.summary, /Do not use the Omen/i, `expected guarded summary for: ${bad}`);
  }

  for (const good of [
    'Unique items are ineligible, but this omen works on Rares, except Uniques.',
    'Unique items are ineligible, but it works on Rare items and cannot be used on Unique or Magic items.',
    'The Omen only affects Rares, but it can be used with a Divine Orb.',
    'This omen works on Rares, not Uniques.',
    'This omen works on both Rare rings and Rare amulets, not Uniques.',
  ]) {
    const res = guardAnswer({ answer: good, summary: good }, q, itemText);
    assert.doesNotMatch(res.answer, /Do not use the Omen/i, `did NOT expect warning for: ${good}`);
    assert.equal(res.summary, good, `summary should stay intact for: ${good}`);
  }
});

// ---------------------------------------------------------------------------
// 8. Real Headless PoB2 0.27.0 Regression Tests (Windows only)
// ---------------------------------------------------------------------------

test('Ch5C-2: Real PoB2 0.27.0 duplicate-skill Weapon Set 2, unavailable Set 3, strict combined-trigger (group 3) non-escape, and Comet (CoC) (group 3)', { timeout: 180000 }, async (t) => {
  if (process.platform !== 'win32') return t.skip('PoB2 Windows worker runs on Windows.');
  const worker = new PatientPob2Engine();
  if (!worker.getAvailability().available) return t.skip('Local offline PoB2 fixture unavailable.');
  t.after(() => worker.stop());

  const dupWsXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build characterName="DupWsHero" level="80" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="0_1" nodes=""/></Tree>
  <Items activeItemSet="1">
    <Item id="1">Rarity: Rare
Weak Wand
Attuned Wand
Item Level: 70
</Item>
    <Item id="2">Rarity: Rare
Strong Wand
Attuned Wand
Item Level: 70
100% increased Spell Damage
</Item>
    <ItemSet id="1" weaponSet="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Weapon 1 Swap" itemId="2"/>
    </ItemSet>
  </Items>
  <Skills activeSkillSet="1"><SkillSet id="1">
    <Skill enabled="true" mainActiveSkill="1" set1="true" set2="false"><Gem nameSpec="Arc" level="5" quality="0" enabled="true"/></Skill>
    <Skill enabled="true" mainActiveSkill="1" set1="false" set2="true"><Gem nameSpec="Arc" level="20" quality="0" enabled="true"/></Skill>
    <Skill enabled="true" mainActiveSkill="1" set1="true" set2="true"><Gem nameSpec="Comet" level="20" quality="0" enabled="true"/></Skill>
  </SkillSet></Skills>
</PathOfBuilding2>`;
  const deps = {
    getConfig: () => ({ askAiUsePob: true, slimMode: false }),
    loadBuild: () => ({ characterName: 'DupWsHero', rawXml: dupWsXml }),
    getBuildSettings: () => ({}),
    engine: worker,
  };

  // Astra RC3 P2-1: Duplicate Arc (Lv 5 Set 1 vs Lv 20 Set 2)
  const arcSet1 = await askSnapshot({ question: 'What is my Arc DPS on weapon set 1?', characterName: 'DupWsHero' }, deps);
  const arcSet2 = await askSnapshot({ question: 'What is my Arc DPS on weapon set 2?', characterName: 'DupWsHero' }, deps);
  assert.ok(arcSet2.combinedDps > arcSet1.combinedDps * 5, `expected Lv 20 Set 2 Arc (${arcSet2.combinedDps}) >> Lv 5 Set 1 Arc (${arcSet1.combinedDps})`);
  assert.equal(arcSet2.activeWeaponSet, 2);

  // Astra RC3 P2-3: Unavailable Set 3 must report weaponSetApplied: false and NOT activeWeaponSet: 3
  const cometSet3 = await askSnapshot({ question: 'What is my Comet DPS on weapon set 3?', characterName: 'DupWsHero' }, deps);
  assert.equal(cometSet3.weaponSetApplied, false);
  assert.equal(cometSet3.activeWeaponSet, undefined);
  assert.equal(cometSet3.measuredWeaponSet, 1);

  // Unavailable Set 3 while Set 2 is saved active must stay on Set 2 (never falling back to Set 1 Arc!)
  const dupSet2SavedXml = dupWsXml.replace('<ItemSet id="1" weaponSet="1">', '<ItemSet id="1" weaponSet="2">');
  const arcSet3WithSet2Saved = await askSnapshot({
    question: 'What is my Arc DPS on weapon set 3?',
    characterName: 'DupWsHero',
  }, {
    ...deps,
    loadBuild: () => ({ characterName: 'DupWsHero', rawXml: dupSet2SavedXml }),
  });
  assert.equal(arcSet3WithSet2Saved.weaponSetApplied, false);
  assert.equal(arcSet3WithSet2Saved.measuredWeaponSet, 2);
  assert.ok(arcSet3WithSet2Saved.combinedDps > arcSet1.combinedDps * 5, `expected Set 3 fallback to stay on Set 2 Lv 20 Arc (${arcSet3WithSet2Saved.combinedDps}) >> Set 1 (${arcSet1.combinedDps})`);

  // Astra RC3 P2-5 + Opus RC3 P3-3 + Astra RC3 P3-7: Combined-trigger (group 3) non-escape & Comet (CoC) (group 3)
  const trigXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build characterName="TrigHero" level="80" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="0_1" nodes=""/></Tree>
  <Items activeItemSet="1"><ItemSet id="1" weaponSet="1"/></Items>
  <Skills activeSkillSet="1"><SkillSet id="1">
    <Skill enabled="true" mainActiveSkill="1"><Gem nameSpec="Spark" level="20" quality="0" enabled="true"/></Skill>
    <Skill enabled="true" mainActiveSkill="1"><Gem nameSpec="Arc" level="5" quality="0" enabled="true"/></Skill>
    <Skill enabled="true" mainActiveSkill="1">
      <Gem nameSpec="Cast on Critical" level="20" quality="0" enabled="true"/>
      <Gem nameSpec="Comet" level="20" quality="0" enabled="true"/>
      <Gem nameSpec="Arc" level="20" quality="0" enabled="false"/>
    </Skill>
  </SkillSet></Skills>
</PathOfBuilding2>`;

  const strictArc = await worker.queryPobData(trigXml, {
    characterName: 'TrigHero',
    queryType: 'skills',
    exactSkill: 'Arc',
    selectedSkillGroups: ['Cast on Critical -> Comet, Arc (group 3)'],
  });
  assert.equal(strictArc.ok, false, `must NOT escape disabled Arc in group 3 to enabled Arc in group 2: ${JSON.stringify(strictArc)}`);

  const cocComet = await worker.queryPobData(trigXml, {
    characterName: 'TrigHero',
    queryType: 'skills',
    query: 'Comet (CoC) (group 3)',
  });
  assert.equal(cocComet.ok, true);
  assert.ok(cocComet.skills.length >= 1, `expected Comet row for Comet (CoC) (group 3), got ${JSON.stringify(cocComet)}`);
  assert.equal(cocComet.skills[0].socketGroupIndex, 3);
  assert.match(cocComet.skills[0].activeSkill, /Comet/i);
});

// ---------------------------------------------------------------------------
// 8. Version bump consistency (1.3.36)
// ---------------------------------------------------------------------------

test('Ch5C-2: Public edition version bumped consistently to 1.3.36', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  const changelog = JSON.parse(fs.readFileSync(path.join(ROOT, 'hub', 'changelog.json'), 'utf8'));
  const notices = fs.readFileSync(path.join(ROOT, 'THIRD_PARTY_NOTICES.txt'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'index.html'), 'utf8');

  const escVer = pkg.version.replace(/\./g, '\\.');
  const [maj, min, pat] = pkg.version.split('.').map(Number);
  assert.ok(maj > 1 || (maj === 1 && (min > 3 || (min === 3 && pat >= 36))), `expected >= 1.3.36, got ${pkg.version}`);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(changelog.latestVersion, pkg.version);
  assert.equal(changelog.releases[0].version, pkg.version);
  assert.ok(changelog.releases.some((r) => r.version === '1.3.36'), '1.3.36 changelog entry preserved');
  assert.match(notices, new RegExp(`^PoE2 Companion Public Edition ${escVer}`, 'm'));
  assert.match(html, new RegExp(`PoE2 Companion v${escVer}`));
});

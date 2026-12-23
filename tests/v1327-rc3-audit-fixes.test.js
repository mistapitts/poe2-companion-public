'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
require('./helpers/isolated-env');

const { loadConfig, normalizeModelCouncil } = require('../hub/config');
const { callAiProvider, PROVIDERS } = require('../hub/providers');
const { KnowledgeBase } = require('../hub/kb');
const { filterCiShoppingPlan, runPublicModelCouncil } = require('../hub/ai');
const { isChaosInoculationBuild, resolveTradeStatFilter, analyzeBuild } = require('../hub/pob-parser');
const { Poe2TradeClient } = require('../hub/trade');
const { CurrencyRatesClient } = require('../hub/currency');
const { detectPoe2PausedFromOcrText } = require('../overlay/pause-guard');
const { detectPoe2WasdMode, resolveEffectivePriceCheckHotkey } = require('../overlay/wasd-guard');
const { REQUIRED_PRIVACY_VERSION, hasCurrentLegalAcceptance } = require('../overlay/legal-consent');

test('RC3 Retired Models Migration & Model-Accurate Effort Mapping', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-rc3-cfg-'));
  try {
    const settingsPath = path.join(tmpDir, 'settings.json');
    fs.writeFileSync(settingsPath, JSON.stringify({
      aiModels: {
        anthropic: 'claude-sonnet-4-5-20250929',
        openai: 'gpt-4o-mini',
        gemini: 'gemini-2.5-flash',
      },
      aiFeatureOverrides: {
        buildCoach: { model: 'claude-sonnet-4-5-20250929', effort: 'high' },
      },
      modelCouncil: {
        slotCount: 3,
        arbiterSlotIndex: 0,
        slots: [
          { provider: 'gemini', model: 'gemini-2.5-flash', effort: 'high' },
          { provider: 'openai', model: 'gpt-4o-mini', effort: 'high' },
          { provider: 'anthropic', model: 'claude-sonnet-4-5-20250929', effort: 'high' },
        ],
      },
    }), 'utf8');
    const loaded = loadConfig(settingsPath);
    assert.equal(loaded.aiModels.anthropic, 'claude-sonnet-5-6');
    assert.equal(loaded.aiModels.openai, PROVIDERS.openai.defaultModel);
    assert.equal(loaded.aiModels.gemini, PROVIDERS.gemini.defaultModel);
    assert.equal(loaded.aiFeatureOverrides.buildCoach.model, 'claude-sonnet-5-6');
    assert.equal(loaded.modelCouncil.slots[2].model, 'claude-sonnet-5-6');
    assert.equal(loaded.modelCouncil.slots[1].model, PROVIDERS.openai.defaultModel);

    // Default slots respect user's saved provider model when slot model omitted
    const norm = normalizeModelCouncil({ slotCount: 2, slots: [{ provider: 'anthropic', model: '' }] }, { aiModels: { anthropic: 'claude-opus-5-6' } });
    assert.equal(norm.slots[0].model, 'claude-opus-5-6');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // Effort mapping checks (mocked fetch — zero network calls!)
  const seenBodies = [];
  const mockFetch = async (_url, opts) => {
    seenBodies.push(JSON.parse(opts.body));
    return {
      ok: true,
      json: async () => ({
        content: [{ type: 'text', text: 'ok' }],
        choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
        stop_reason: 'end_turn',
      }),
    };
  };
  await callAiProvider({ provider: 'anthropic', apiKey: 'k', model: 'claude-opus-4-6', reasoningEffort: 'xhigh', systemPrompt: 's', userPrompt: 'u', fetchImpl: mockFetch });
  assert.equal(seenBodies[0].output_config.effort, 'high');
  await callAiProvider({ provider: 'anthropic', apiKey: 'k', model: 'claude-sonnet-4-6', reasoningEffort: 'max', systemPrompt: 's', userPrompt: 'u', fetchImpl: mockFetch });
  assert.equal(seenBodies[1].output_config.effort, 'max');
  await callAiProvider({ provider: 'anthropic', apiKey: 'k', model: 'claude-opus-4-8', reasoningEffort: 'xhigh', systemPrompt: 's', userPrompt: 'u', fetchImpl: mockFetch });
  assert.equal(seenBodies[2].output_config.effort, 'xhigh');
  await callAiProvider({ provider: 'anthropic', apiKey: 'k', model: 'claude-haiku-5-5', reasoningEffort: 'high', systemPrompt: 's', userPrompt: 'u', fetchImpl: mockFetch });
  assert.equal(seenBodies[3].output_config.effort, 'high');
  await callAiProvider({ provider: 'openai', apiKey: 'k', model: 'gpt-6.3-astra', reasoningEffort: 'max', systemPrompt: 's', userPrompt: 'u', fetchImpl: mockFetch });
  assert.equal(seenBodies[4].reasoning_effort, 'xhigh');
});

test('RC3 Council Fallback Preserves Full Long JSON, Validates Truncation & Aborts Timed-Out Requests', async () => {
  const longAnswer = 'A'.repeat(7000);
  const longValidJson = JSON.stringify({ answer: longAnswer });
  let abortedCount = 0;

  const cfg = {
    aiModels: { gemini: 'gemini-3.5-flash-lite', openai: 'gpt-5.4-mini' },
    apiKeys: { gemini: 'gk', openai: 'ok' },
    modelCouncil: {
      slotCount: 2,
      arbiterSlotIndex: 0,
      slots: [
        { provider: 'gemini', model: 'gemini-3.5-flash-lite', effort: 'high' },
        { provider: 'openai', model: 'gpt-5.4-mini', effort: 'high' },
      ],
    },
  };

  // 1. Arbiter returns truncated JSON -> falls back to FULL un-truncated specialist JSON (7000+ chars!)
  const res = await runPublicModelCouncil({
    cfg,
    systemPrompt: 'sys',
    userPrompt: 'user',
    expectJson: true,
    fetchImpl: async (url) => {
      if (String(url).includes('generativelanguage')) {
        return {
          ok: true,
          json: async () => ({
            candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{"answer":"cut off' }] } }],
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          choices: [{ finish_reason: 'stop', message: { content: longValidJson } }],
        }),
      };
    },
  });
  assert.equal(res.text, longValidJson);
  assert.equal(JSON.parse(res.text).answer.length, 7000);
  assert.match(res.arbiterFallbackNotice, /Arbiter/);

  // 2. Timeout aborts underlying fetch signal!
  await assert.rejects(
    runPublicModelCouncil({
      cfg: { ...cfg, modelCouncil: { ...cfg.modelCouncil, slotCount: 1 } },
      systemPrompt: 'sys',
      userPrompt: 'user',
      slotTimeoutMs: 30,
      fetchImpl: (_url, opts) => new Promise((_resolve, reject) => {
        opts?.signal?.addEventListener('abort', () => {
          abortedCount += 1;
          reject(new Error('aborted'));
        });
      }),
    }),
    /timed out/i
  );
  assert.equal(abortedCount, 1);
});

test('RC3 Act-Aware KB Relevance, CI Detection/Filtering & Campaign Sync', () => {
  const kb = new KnowledgeBase(
    path.join(__dirname, '..', 'kb'),
    path.join(os.tmpdir(), `poe2-pub-rc3-notes-${Date.now()}.md`)
  );
  // Unrelated Act questions must NOT cross the auto-answer topical gate!
  for (const q of [
    'Best weapon for act 1',
    'How much does a mana flask cost in Act 4?',
    'How much life should I have in Act 1?',
    'What are good currency farming points in Act 4?',
  ]) {
    const hits = kb.search(q, { maxSections: 2, zone: 'Clearfell' });
    const wouldAutoAnswer = Boolean(hits.length && hits[0].score >= 6 && (hits[0].topicalScore ?? hits[0].score) >= 3 && (hits[0].topicalHits ?? 2) >= 2);
    assert.equal(wouldAutoAnswer, false, `Query "${q}" should NOT auto-answer from KB`);
  }

  // CI detection must NOT trigger on PoB Notes mentioning "Chaos Inoculation" for a 2,600 Life build!
  const lifeBuildWithCiNote = {
    level: 75,
    stats: { life: 2600, energyShield: 1000, fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 0 },
    keystones: [],
    rawXml: '<PathOfBuilding><Notes>Plan to transition to Chaos Inoculation at level 88.</Notes></PathOfBuilding>',
    equipped: {},
  };
  assert.equal(isChaosInoculationBuild(lifeBuildWithCiNote), false);

  // Real CI build (Life=1) gets CI-safe capped-res rune fallback (no Body Rune / max Life!)
  const realCiBuild = {
    level: 85,
    stats: { life: 1, energyShield: 5000, fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 100 },
    keystones: ['Chaos Inoculation'],
    equipped: {},
    skills: [],
  };
  assert.equal(isChaosInoculationBuild(realCiBuild), true);
  const ciAnalysis = analyzeBuild(realCiBuild, { focusTick: 6 });
  assert.equal(ciAnalysis.runeRecs.some((r) => /Body Rune|max Life/i.test(`${r.label} ${r.reason}`)), false);

  // "+60 Life / Chaos Res" must NOT resolve to pure Maximum Life!
  assert.equal(resolveTradeStatFilter('+60 Life / Chaos Res'), null);

  // CI filter: preserves "quality of life" and Wand Body Rune (ES in 1.0), replaces Option A Life reason when switching to B!
  const plan = {
    summary: 'Great quality of life upgrade for ES mapping.',
    recommendedOption: 'A',
    recommendedReason: 'Adds +100 maximum Life for bossing.',
    easyCrafts: [
      { slot: 'Wand', action: 'Socket a Body Rune in your Wand for Energy Shield', why: 'ES boost' },
      { slot: 'Body Armour', action: 'Socket a Body Rune for durability', why: 'More health' },
    ],
    shoppingOptions: {
      A: {
        title: 'Life Belt',
        why: 'Big Life pool',
        items: [{ slot: 'Belt', title: 'Belt', targetMods: ['+100 to maximum Life'] }],
      },
      B: {
        title: 'High ES Circlet',
        why: 'Adds +250 Energy Shield and caps Cold Res.',
        items: [{ slot: 'Helmet', title: 'ES Circlet', targetMods: ['+250 to Energy Shield'] }],
      },
    },
  };
  filterCiShoppingPlan(plan);
  assert.match(plan.summary, /quality of life/i);
  assert.equal(plan.easyCrafts.length, 1);
  assert.equal(plan.easyCrafts[0].slot, 'Wand');
  assert.equal(plan.recommendedOption, 'B');
  assert.doesNotMatch(plan.recommendedReason, /maximum Life/i);
  assert.match(plan.recommendedReason, /Energy Shield/i);
});

test('RC3 Auto-Pause, WASD Guard, Special-Variant Pricing & Privacy Version Bump', async () => {
  // Pause Guard fixes
  assert.equal(detectPoe2PausedFromOcrText('SKILL POINTS: 6\nWEAPON SET:').paused, true);
  assert.equal(detectPoe2PausedFromOcrText('World of Pain\nQuests updated').paused, false);
  const resumeOnly = detectPoe2PausedFromOcrText('RESUME');
  assert.equal(resumeOnly.paused, false);
  assert.equal(resumeOnly.uncertain, true);

  // WASD Guard custom documentsDir + uncertain stability
  const tmpDocs = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-wasd-'));
  try {
    const iniDir = path.join(tmpDocs, 'My Games', 'Path of Exile 2');
    fs.mkdirSync(iniDir, { recursive: true });
    fs.writeFileSync(path.join(iniDir, 'poe2_production_Config.ini'), '[GENERAL]\nuser_input_mode=wasd\n', 'utf8');
    assert.equal(detectPoe2WasdMode({ documentsDir: tmpDocs }), true);
    assert.equal(resolveEffectivePriceCheckHotkey({ wasdDetected: null, savedHotkey: 'F2', customized: false }), 'F2');
  } finally {
    fs.rmSync(tmpDocs, { recursive: true, force: true });
  }

  // Trade special-variant broadening emits warning + exactVariantSummary
  const tradeTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-rc3-trade-'));
  try {
  const trade = new Poe2TradeClient(tradeTmp);
  trade.resolveCanonicalBaseType = async () => ({ matched: false, catalogLoaded: true, baseType: null });
  trade._fetchJson = async (url) => {
    if (String(url).includes('/search/')) return { id: 'q1', total: 2, result: ['a', 'b'] };
    return {
      result: [
        { id: 'a', listing: { price: { amount: 23, currency: 'divine' }, account: { name: 'x' } }, item: { name: 'Trampletoe', baseType: 'Runemastered Greaves', frameType: 3 } },
        { id: 'b', listing: { price: { amount: 5, currency: 'exalted' }, account: { name: 'y' } }, item: { name: 'Trampletoe', baseType: 'Trimmed Greaves', frameType: 3 } },
      ],
    };
  };
  const tradeRes = await trade.search({
    league: 'Conquerors of Wraeclast',
    parsedItem: { rarity: 'Unique', name: 'Trampletoe', baseType: 'Trimmed Greaves', itemClass: 'Boots' },
  });
  assert.equal(tradeRes.baseTypeBroadened, true);
  assert.ok(tradeRes.warning);
  assert.equal(tradeRes.exactVariantSummary.median, 5);

  // poe.ninja lookup still resolves Unique when row omits baseType
  const curr = new CurrencyRatesClient(tradeTmp);
  curr.getCategory = async () => ({
    category: 'UniqueAccessories',
    categoryLabel: 'Unique Accessories',
    divineExaltedRate: 120,
    source: 'mock',
    rates: [{ name: 'Headhunter', baseType: null, variant: null, exaltedValue: 5000 }],
  });
  const hh = await curr.lookupItem('Conquerors of Wraeclast', 'Headhunter', 'Belts', null, 'Unique', 'Heavy Belt');
  assert.equal(hh?.exaltedValue, 5000);
  } finally {
    fs.rmSync(tradeTmp, { recursive: true, force: true });
  }

  // Privacy version bumped to 1.1.0 -> old 1.0.0 receipt requires renewed consent!
  assert.equal(REQUIRED_PRIVACY_VERSION, '1.1.0');
  assert.equal(hasCurrentLegalAcceptance({
    legalAcceptance: {
      accepted: true,
      termsVersion: '1.0.0',
      privacyVersion: '1.0.0',
      acceptedAtUtc: '2026-12-20T00:00:00.000Z',
      appVersion: '1.3.26',
      edition: 'public',
    },
  }), false);
});

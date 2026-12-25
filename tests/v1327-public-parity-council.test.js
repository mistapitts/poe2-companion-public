const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
require('./helpers/isolated-env');

const { KnowledgeBase } = require('../hub/kb');
const { CurrencyRatesClient } = require('../hub/currency');
const { Poe2TradeClient } = require('../hub/trade');
const { createLocalHubServer } = require('../hub/server');
const { normalizeModelCouncil, loadConfig, saveConfig } = require('../hub/config');
const { filterCiShoppingPlan, runPublicModelCouncil } = require('../hub/ai');
const { isChaosInoculationBuild, isLifeCentricTradeStat, normalizeUniqueName, isUniqueItemCard } = require('../hub/pob-parser');
const { detectPoe2PausedFromOcrText } = require('../overlay/pause-guard');
const { detectPoe2WasdMode, resolveEffectivePriceCheckHotkey } = require('../overlay/wasd-guard');

test('Act-aware KB search prevents Act 4 query from returning Act 1 and reflects Patch 1.0 fixes', () => {
  const kb = new KnowledgeBase(path.join(__dirname, '..', 'kb'));
  const act4Hits = kb.search('What are the permanent buffs in Act 4?', { maxSections: 4 });
  assert.ok(act4Hits.length > 0);
  assert.ok(act4Hits.every((h) => !/\bact\s*1\b/i.test(h.heading)));
  const act4Text = act4Hits.map((h) => h.body).join('\n');
  assert.match(act4Text, /Kaom's Lesson|Rakiata's Lesson/i);
  assert.match(act4Text, /24/);

  const act3Hits = kb.search('Act 3 Mektul Molten Vault bench', { maxSections: 3 });
  assert.match(act3Hits.map((h) => h.body).join('\n'), /Forgemaster's Bench/i);

  const mechHits = kb.search('Spirit campaign bosses Blighted Crypt', { maxSections: 3 });
  assert.match(mechHits.map((h) => h.body).join('\n'), /100 permanent campaign Spirit/i);

  // Unrelated Act 4 economy query must NOT get boosted into Act 4 Permanent Buffs!
  const unrelatedHits = kb.search('How much does a Divine Orb cost in Act 4?', { maxSections: 3 });
  assert.ok(!unrelatedHits.length || unrelatedHits[0].score < 6, 'Unrelated Act 4 economy query must not trigger KB auto-answer');
});

test('CurrencyRatesClient.lookupItem matches exact baseType and excludes Runemastered/Foil variants', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-curr-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const client = new CurrencyRatesClient(tmpDir, {
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: new Map(),
      json: async () => ({
        core: { primary: 'exalted', rates: { divine: 0.004 } },
        lines: [
          { id: '1', name: 'Trampletoe', baseType: 'Runemastered Trimmed Greaves', primaryValue: 6800, listingCount: 12, detailsId: 'trampletoe-runemastered' },
          { id: '2', name: 'Trampletoe', baseType: 'Trimmed Greaves', primaryValue: 5, listingCount: 400, detailsId: 'trampletoe-trimmed-greaves' },
        ],
      }),
    }),
  });
  const normalHit = await client.lookupItem('Conquerors of Wraeclast', 'Trampletoe', 'Boots', null, 'Unique', 'Trimmed Greaves');
  assert.ok(normalHit);
  assert.equal(normalHit.baseType, 'Trimmed Greaves');
  assert.equal(normalHit.exaltedValue, 5);

  const runeHit = await client.lookupItem('Conquerors of Wraeclast', 'Trampletoe', 'Boots', null, 'Unique', 'Runemastered Trimmed Greaves');
  assert.ok(runeHit);
  assert.equal(runeHit.baseType, 'Runemastered Trimmed Greaves');
  assert.equal(runeHit.exaltedValue, 6800);
});

test('Poe2TradeClient.buildTradeQuery honors matchBaseType=false for Uniques', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-trade-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const client = new Poe2TradeClient(tmpDir);
  const q1 = client.buildTradeQuery({
    parsedItem: { rarity: 'Unique', name: 'Trampletoe', baseType: 'Trimmed Greaves' },
    options: { matchBaseType: false },
  });
  const payload = q1.query || q1;
  assert.equal(payload.name, 'Trampletoe');
  assert.equal(payload.type, undefined);
});

test('Hardened pause-guard rejects prose sentences and detects Passive Tree / World Map', () => {
  assert.equal(detectPoe2PausedFromOcrText('my game paused itself, hit resume twice').paused, false);
  assert.equal(detectPoe2PausedFromOcrText('GAME PAUSED\nRESUME\nOPTIONS').paused, true);
  assert.equal(detectPoe2PausedFromOcrText('PASSIVE SKILLS\nSKILL POINTS: 6\nWEAPON SET I').paused, true);
  assert.equal(detectPoe2PausedFromOcrText('WORLD\nQUESTS\nSHOW POINTS OF INTEREST').paused, true);
});

test('WASD guard detects WASD mode, defaults to F2, and only reverts F2 when non-WASD confirmed', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-wasd-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const iniPath = path.join(tmpDir, 'poe2_production_Config.ini');
  fs.writeFileSync(iniPath, '[GENERAL]\nuser_input_mode=wasd\n', 'utf8');
  assert.equal(detectPoe2WasdMode(iniPath), true);
  assert.equal(resolveEffectivePriceCheckHotkey({ wasdDetected: true, savedHotkey: 'CommandOrControl+D', customized: false }), 'F2');
  assert.equal(resolveEffectivePriceCheckHotkey({ wasdDetected: false, savedHotkey: 'F2', customized: false }), 'CommandOrControl+D');
  assert.equal(resolveEffectivePriceCheckHotkey({ wasdDetected: null, savedHotkey: 'F2', customized: false }), 'F2');
  assert.equal(detectPoe2WasdMode(path.join(tmpDir, 'missing.ini')), null);
});

test('CI Shopping Plan filter blocks Life stats, ID-only Life stats, wrapped Life prose, and shifts recommendedOption off incompatible bundle', () => {
  assert.equal(isChaosInoculationBuild({ stats: { life: 1, energyShield: 4200, chaosRes: 100 } }), true);
  assert.equal(isLifeCentricTradeStat({ id: 'explicit.stat_3299347043' }), true);
  assert.equal(normalizeUniqueName('None'), '');
  assert.equal(isUniqueItemCard({ kind: 'Rare', uniqueName: 'Headhunter' }), true);
  assert.equal(isUniqueItemCard({ kind: 'Rare', uniqueName: 'N/A' }), false);

  const plan = {
    summary: 'Stack as much\nLife as possible',
    recommendedOption: 'A',
    shoppingOptions: {
      A: {
        title: 'Life Belt Upgrade',
        why: 'Prioritize\nLife on belt',
        items: [
          { slot: 'Belt', kind: 'Rare', title: 'ES Belt', targetStats: ['+50 Energy Shield'], tradeStatFilters: [{ id: 'explicit.stat_3299347043', required: true }] },
        ],
      },
      B: {
        title: 'Energy Shield Focus',
        why: 'Boosts ES pool safely for CI.',
        items: [
          { slot: 'Shield', kind: 'Rare', title: 'High ES Focus', targetStats: ['+200 Energy Shield'] },
        ],
      },
    },
    buffsAndTattoos: 'Prioritize\nLife on your belt',
  };
  filterCiShoppingPlan(plan);
  assert.equal(plan.recommendedOption, 'B');
  assert.doesNotMatch(plan.summary, /stack as much/i);
  assert.doesNotMatch(plan.shoppingOptions.A.why, /prioritize\s+life/i);
  assert.doesNotMatch(plan.buffsAndTattoos, /prioritize\s+life/i);
  assert.ok(plan.ciFilterNotice);
});

test('Public 1-5 Model Council config normalization and multi-model Arbiter execution', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-cfg-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const settingsPath = path.join(tmpDir, 'settings.json');
  const saved = saveConfig({
    aiMode: 'api',
    apiKeys: { gemini: 'gem-key', openai: 'oa-key', anthropic: 'ant-key' },
    modelCouncil: {
      slotCount: 3,
      arbiterSlotIndex: 2,
      slots: [
        { provider: 'gemini', model: 'gemini-2.5-flash', effort: 'high' },
        { provider: 'openai', model: 'gpt-5-mini', effort: 'xhigh' },
        { provider: 'anthropic', model: 'claude-sonnet-5-6', effort: 'max' },
        { provider: 'xai', model: 'grok-3-mini', effort: 'medium' },
        { provider: 'openrouter', model: 'google/gemini-2.5-flash', effort: 'medium' },
      ],
    },
  }, settingsPath);
  const reloaded = loadConfig(settingsPath);
  assert.equal(reloaded.modelCouncil.slotCount, 3);
  assert.equal(reloaded.modelCouncil.arbiterSlotIndex, 2);
  assert.equal(reloaded.modelCouncil.slots[2].provider, 'anthropic');

  // Clamping out-of-range council sizes & arbiter index
  const clamped = normalizeModelCouncil({ slotCount: 99, arbiterSlotIndex: 10 });
  assert.equal(clamped.slotCount, 5);
  assert.equal(clamped.arbiterSlotIndex, 4);

  const calls = [];
  const fakeFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    if (url.includes('generativelanguage.googleapis.com')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ candidates: [{ content: { parts: [{ text: 'Gemini Specialist Draft: Take Chaos Inoculation.' }] } }] }),
      };
    }
    if (url.includes('api.openai.com')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: 'OpenAI Specialist Draft: Cap Lightning Res first.' } }] }),
      };
    }
    if (url.includes('api.anthropic.com')) {
      assert.match(body.messages[0].content[0].text, /Gemini Specialist Draft/);
      assert.match(body.messages[0].content[0].text, /OpenAI Specialist Draft/);
      assert.equal(body.output_config?.effort, 'max');
      return {
        ok: true,
        status: 200,
        json: async () => ({ content: [{ type: 'text', text: JSON.stringify({ answer: 'Arbiter Final Answer: Cap Lightning Res then allocate CI.' }) }] }),
      };
    }
    throw new Error(`Unexpected URL ${url}`);
  };

  const out = await runPublicModelCouncil({
    cfg: saved,
    systemPrompt: 'PoE 2 Build Coach',
    userPrompt: 'What should I fix next?',
    fetchImpl: fakeFetch,
  });
  assert.equal(out.councilUsed, true);
  assert.equal(out.arbiterSlotIndex, 2);
  assert.equal(out.stages.length, 3);
  assert.match(out.text, /Arbiter Final Answer/);
  assert.equal(calls.length, 3);
});

test('Public server /api/build/chat runs user-configured Model Council when useCouncil=true and /api/build/advise guards broken imports', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-srv-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const prevInboxEnv = process.env.POE2_AGENT_INBOX_DIR;
  process.env.POE2_AGENT_INBOX_DIR = path.join(tmpDir, 'agent-inbox');
  const fakeFetch = async (url) => {
    if (url.includes('generativelanguage.googleapis.com')) {
      return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'Specialist 1 view' }] } }] }) };
    }
    if (url.includes('api.openai.com')) {
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify({ answer: 'OpenAI Arbiter final verdict' }) } }] }) };
    }
    return { ok: true, status: 200, json: async () => ({ core: { primary: 'exalted', rates: {} }, lines: [] }) };
  };
  const { server } = createLocalHubServer({ dataDir: tmpDir, fetchImpl: fakeFetch, watchAnswers: false });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    // Save 2-slot council with Slot 2 (OpenAI) as Arbiter and NO global Gemini key -> Council must STILL run!
    const setRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        aiMode: 'api',
        aiProvider: 'gemini',
        apiKeys: { gemini: '', openai: 'oa-key' },
        modelCouncil: {
          slotCount: 2,
          arbiterSlotIndex: 1,
          slots: [
            { provider: 'openai', model: 'gpt-4o-mini', effort: 'high' },
            { provider: 'openai', model: 'gpt-4o-mini', effort: 'high' },
          ],
        },
      }),
    });
    assert.equal(setRes.status, 200);

    // 1. Broken import guard catches real parser shape `build.equipped = {}` at $0 without calling provider
    const brokenRes = await fetch(`${baseUrl}/api/build/advise`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        build: { characterName: 'EmptyChar', level: 40, equipped: {} },
        budget: '1-5 div',
        league: 'Conquerors of Wraeclast',
      }),
    });
    const brokenJson = await brokenRes.json();
    assert.equal(brokenRes.status, 200);
    assert.equal(brokenJson.importIncomplete, true);

    // 2. Ready OpenAI Council runs even when global aiProvider='gemini' has no key!
    const chatRes = await fetch(`${baseUrl}/api/build/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        build: { characterName: 'TestHero', level: 85, className: 'Witch', stats: { life: 1, energyShield: 5000, chaosRes: 100 }, equipped: { Belt: { slot: 'Belt', name: 'Belt' } } },
        question: 'How do I scale DPS?',
        useCouncil: true,
        councilSlotCount: 2,
        councilArbiterSlotIndex: 1,
      }),
    });
    const chatJson = await chatRes.json();
    assert.equal(chatRes.status, 200);
    assert.equal(chatJson.councilUsed, true);
    assert.equal(chatJson.arbiterSlotIndex, 1);
    assert.match(chatJson.answer, /OpenAI Arbiter final verdict/);
  } finally {
    await new Promise((r) => server.close(r));
    if (prevInboxEnv === undefined) delete process.env.POE2_AGENT_INBOX_DIR;
    else process.env.POE2_AGENT_INBOX_DIR = prevInboxEnv;
  }
});

test('Public Round 2 regressions: hybrid Life/ES filter, Runemastered base preservation, Arbiter fallback & release version sync', async (t) => {
  const { resolveTradeStatFilter } = require('../hub/pob-parser');
  assert.equal(resolveTradeStatFilter('+60 Life/ES', null), null, 'Hybrid Life/ES must not resolve to pure Maximum Life');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-r2-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const tradeClient = new Poe2TradeClient(tmpDir);
  tradeClient.itemsCatalog = {
    exactMap: new Map([['trimmed greaves', { type: 'Trimmed Greaves', groupId: 'armour' }]]),
    entries: [{ type: 'Trimmed Greaves', lower: 'trimmed greaves', groupId: 'armour', len: 15 }],
  };
  const resolved = await tradeClient.resolveCanonicalBaseType({ rarity: 'Unique', name: 'Trampletoe', baseType: 'Runemastered Trimmed Greaves', itemClass: 'Boots' });
  assert.equal(resolved.baseType, 'Runemastered Trimmed Greaves');
  assert.equal(resolved.matched, false);

  // Arbiter failure falls back cleanly to surviving specialist draft instead of returning empty success
  const fallbackOut = await runPublicModelCouncil({
    cfg: {
      aiMode: 'api',
      apiKeys: { openai: 'oa', anthropic: 'ant' },
      modelCouncil: {
        slotCount: 2,
        arbiterSlotIndex: 1,
        slots: [
          { provider: 'openai', model: 'gpt-4o-mini', effort: 'high' },
          { provider: 'anthropic', model: 'claude-sonnet-5-6', effort: 'high' },
        ],
      },
    },
    systemPrompt: 'Coach',
    userPrompt: 'Check build',
    fetchImpl: async (url) => {
      if (url.includes('api.openai.com')) {
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'Surviving Specialist Draft' } }] }) };
      }
      return { ok: false, status: 503, text: async () => 'Overloaded' };
    },
  });
  assert.match(fallbackOut.text, /Surviving Specialist Draft/);
  assert.match(fallbackOut.arbiterFallbackNotice, /failed/i);
  assert.equal(fallbackOut.failedStages.length, 1);

  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  const html = fs.readFileSync(path.join(__dirname, '..', 'overlay', 'renderer', 'index.html'), 'utf8');
  const releaseNotes = require('../hub/changelog.json');
  assert.equal(pkg.version, releaseNotes.latestVersion);
  assert.equal(pkg.version, releaseNotes.releases[0].version);
  assert.ok(html.includes('PoE2 Companion v' + pkg.version), 'the HTML fallback matches the packaged version');
});

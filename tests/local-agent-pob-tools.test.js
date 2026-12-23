const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
require('./helpers/isolated-env');

const { createLocalHubServer } = require('../hub/server');

test('Local subscription agent Build Coach gets live PoB2 & Trade tool APIs and harness instructions', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-agent-pob-tools-'));
  const dataDir = path.join(tmpRoot, 'data');
  const inboxDir = path.join(tmpRoot, 'inbox');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(
    path.join(dataDir, 'settings.json'),
    JSON.stringify({ aiMode: 'agent-inbox', agentInboxDir: inboxDir }, null, 2),
    'utf8'
  );

  const calls = [];
  const mockPobService = {
    getAvailability: () => ({ available: true, pobDir: 'C:\\MockPoB2' }),
    getCharacterSnapshot: async (name) => {
      calls.push({ fn: 'getCharacterSnapshot', name });
      return {
        ok: true,
        hasBuild: true,
        rawXmlAvailable: true,
        pobEngine: { available: true },
        build: { characterName: name || 'TestExile', className: 'Huntress', level: 72, mainSkill: 'Lightning Spear' },
      };
    },
    simulateWhatIf: async (payload) => {
      calls.push({ fn: 'simulateWhatIf', payload });
      return { ok: true, dpsDeltaPct: 18.4, ehpDeltaPct: 4.2, label: payload.label || 'whatif' };
    },
    simulateItem: async (payload) => {
      calls.push({ fn: 'simulateItem', payload });
      return { ok: true, slot: payload.slot, dpsDeltaPct: 12.1 };
    },
    simulateBundle: async (payload) => {
      calls.push({ fn: 'simulateBundle', payload });
      return { ok: true, itemCount: (payload.items || []).length, dpsDeltaPct: 24.5 };
    },
    queryPobData: async (payload) => {
      calls.push({ fn: 'queryPobData', payload });
      return { ok: true, queryType: payload.queryType, matches: [{ name: 'Primal Armament' }] };
    },
    runLabReport: async (payload) => {
      calls.push({ fn: 'runLabReport', payload });
      return { ok: true, supportGems: { availableNow: [{ name: 'Primal Armament', dpsDeltaPct: 19.2 }] } };
    },
  };

  const mockTrade = {
    search: async ({ league, parsedItem }) => {
      calls.push({ fn: 'tradeSearch', league, baseType: parsedItem?.baseType });
      return { total: 42, medianPrice: '5 exalted', listings: [] };
    },
  };

  const { server, agentInbox } = createLocalHubServer({
    dataDir,
    pobService: mockPobService,
    tradeClient: mockTrade,
    watchAnswers: false,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  agentInbox.configure({ apiBaseUrl: base });

  try {
    // 1. /api/agent/instructions lists all live PoB2 & Trade endpoints
    const inst = await (await fetch(`${base}/api/agent/instructions`)).json();
    assert.equal(inst.ok, true);
    assert.equal(inst.endpoints.character, `${base}/api/agent/character`);
    assert.equal(inst.endpoints.pobWhatIf, `${base}/api/agent/pob/whatif`);
    assert.equal(inst.endpoints.pobSimulateItem, `${base}/api/agent/pob/simulate-item`);
    assert.equal(inst.endpoints.pobSimulateBundle, `${base}/api/agent/pob/simulate-bundle`);
    assert.equal(inst.endpoints.pobQuery, `${base}/api/agent/pob/query`);
    assert.equal(inst.endpoints.pobLab, `${base}/api/agent/pob/lab`);
    assert.equal(inst.endpoints.tradeSearch, `${base}/api/agent/trade/search`);
    assert.match(inst.markdown, /Live Build Coach & Path of Building 2 Tool APIs/);

    // 2. Call every PoB2 & Trade endpoint directly as a local subscription agent
    const charRes = await (await fetch(`${base}/api/agent/character?name=TestExile`)).json();
    assert.equal(charRes.ok, true);
    assert.equal(charRes.build.characterName, 'TestExile');

    const whatIfRes = await (await fetch(`${base}/api/agent/pob/whatif`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ addSupportName: 'Primal Armament', selectedSkillGroups: ['Lightning Spear'] }),
    })).json();
    assert.equal(whatIfRes.ok, true);
    assert.equal(whatIfRes.dpsDeltaPct, 18.4);

    const itemRes = await (await fetch(`${base}/api/agent/pob/simulate-item`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slot: 'Weapon 1', itemText: 'Rarity: Rare\nTest Spear\nWinged Spear' }),
    })).json();
    assert.equal(itemRes.ok, true);
    assert.equal(itemRes.dpsDeltaPct, 12.1);

    const bundleRes = await (await fetch(`${base}/api/agent/pob/simulate-bundle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [{ slot: 'Boots', itemText: 'Rarity: Rare\nBoots' }] }),
    })).json();
    assert.equal(bundleRes.ok, true);
    assert.equal(bundleRes.itemCount, 1);

    const queryRes = await (await fetch(`${base}/api/agent/pob/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ queryType: 'gems', query: 'Primal' }),
    })).json();
    assert.equal(queryRes.ok, true);
    assert.equal(queryRes.matches[0].name, 'Primal Armament');

    const labRes = await (await fetch(`${base}/api/agent/pob/lab`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })).json();
    assert.equal(labRes.ok, true);

    const tradeRes = await (await fetch(`${base}/api/agent/trade/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        itemText: 'Item Class: Relics\nRarity: Magic\nRevitalising Amphora Relic\n--------\nItem Level: 24\n--------\n{ Prefix Modifier "Revitalising" (Tier: 5) }\n19(16-20)% increased Honour restored',
      }),
    })).json();
    assert.equal(tradeRes.ok, true);
    assert.equal(tradeRes.total, 42);
    assert.equal(calls.find((c) => c.fn === 'tradeSearch')?.baseType, 'Amphora Relic');

    // 3. Build Coach question written to inbox includes the live local PoB2 harness block
    const chatRes = await (await fetch(`${base}/api/build/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        build: {
          characterName: 'TestExile',
          className: 'Huntress',
          level: 72,
          mainSkill: 'Lightning Spear',
          stats: { dps: 12000, life: 2200, ehp: 8500, fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 0 },
          equipped: [],
          skills: [],
        },
        question: 'Should I swap Primal Armament for Martial Tempo?',
      }),
    })).json();
    assert.equal(chatRes.ok, true);
    assert.ok(chatRes.pendingQuestionId);

    const qJson = JSON.parse(
      fs.readFileSync(path.join(inboxDir, 'questions', chatRes.pendingQuestionId, 'question.json'), 'utf8')
    );
    assert.match(qJson.question, /LOCAL BUILD COACH HARNESS — LIVE PoB2 & TRADE TOOLS/);
    assert.match(qJson.question, /\/api\/agent\/pob\/whatif/);
    assert.doesNotMatch(qJson.question, /without requesting tool calls/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

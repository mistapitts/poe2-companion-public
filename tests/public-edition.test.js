const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { fetchAvailableModels, callAiProvider, listProviderMetadata } = require('../hub/providers');
const { createLocalHubServer } = require('../hub/server');
const { parsePoe2Item, evaluateWaystoneDanger } = require('../hub/item-parser');
const { parseZoneFromLine, parseCharacterLevelLine } = require('../overlay/client-log');

const ROOT = path.resolve(__dirname, '..');

function mockJsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return body; },
    async text() { return JSON.stringify(body); },
  };
}

test('All 6 major AI providers fetch & filter live models cleanly', async () => {
  const providers = listProviderMetadata();
  assert.equal(providers.length, 6);

  // 1. Gemini
  const gemModels = await fetchAvailableModels({
    provider: 'gemini',
    apiKey: 'AIzaTestKey',
    fetchImpl: async (url) => {
      assert.ok(url.includes('generativelanguage.googleapis.com/v1beta/models'));
      return mockJsonResponse({
        models: [
          { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/text-embedding-004', displayName: 'Embedding', supportedGenerationMethods: ['embedContent'] },
        ],
      });
    },
  });
  assert.equal(gemModels.length, 1);
  assert.equal(gemModels[0].id, 'gemini-2.5-flash');

  // 2. OpenAI
  const oaiModels = await fetchAvailableModels({
    provider: 'openai',
    apiKey: 'sk-test',
    fetchImpl: async (url, opts) => {
      assert.equal(url, 'https://api.openai.com/v1/models');
      assert.equal(opts.headers.Authorization, 'Bearer sk-test');
      return mockJsonResponse({
        data: [
          { id: 'gpt-4o-mini', created: 200, owned_by: 'openai' },
          { id: 'o3-mini', created: 300, owned_by: 'openai' },
          { id: 'text-embedding-3-large', created: 400, owned_by: 'openai' },
          { id: 'whisper-1', created: 100, owned_by: 'openai' },
        ],
      });
    },
  });
  assert.deepEqual(oaiModels.map((m) => m.id), ['o3-mini', 'gpt-4o-mini']);

  // 3. Anthropic
  const claudeModels = await fetchAvailableModels({
    provider: 'anthropic',
    apiKey: 'sk-ant-test',
    fetchImpl: async (url, opts) => {
      assert.ok(url.startsWith('https://api.anthropic.com/v1/models'));
      assert.equal(opts.headers['x-api-key'], 'sk-ant-test');
      return mockJsonResponse({
        data: [{ id: 'claude-sonnet-4-5-20250929', display_name: 'Claude Sonnet 4.5' }],
      });
    },
  });
  assert.equal(claudeModels[0].id, 'claude-sonnet-4-5-20250929');

  // 4. xAI
  const xaiModels = await fetchAvailableModels({
    provider: 'xai',
    apiKey: 'xai-test',
    fetchImpl: async (url) => {
      assert.equal(url, 'https://api.x.ai/v1/models');
      return mockJsonResponse({
        data: [{ id: 'grok-3-mini' }, { id: 'grok-2-image' }],
      });
    },
  });
  assert.deepEqual(xaiModels.map((m) => m.id), ['grok-3-mini']);

  // 5. OpenRouter
  const orModels = await fetchAvailableModels({
    provider: 'openrouter',
    apiKey: 'sk-or-test',
    fetchImpl: async (url) => {
      assert.equal(url, 'https://openrouter.ai/api/v1/models');
      return mockJsonResponse({
        data: [{ id: 'anthropic/claude-sonnet-4', name: 'Claude Sonnet 4', context_length: 200000 }],
      });
    },
  });
  assert.equal(orModels[0].id, 'anthropic/claude-sonnet-4');

  // 6. Ollama / Local
  const ollamaModels = await fetchAvailableModels({
    provider: 'ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    fetchImpl: async () => mockJsonResponse({ data: [{ id: 'llama3.2:latest' }] }),
  });
  assert.equal(ollamaModels[0].id, 'llama3.2:latest');
});

test('Multi-provider callAiProvider formats requests properly for Gemini, OpenAI, and Anthropic', async () => {
  // Gemini with screenshot + search grounding
  const gOut = await callAiProvider({
    provider: 'gemini',
    apiKey: 'AIzaTest',
    model: 'gemini-2.5-flash',
    systemPrompt: 'PoE2 only',
    userPrompt: 'Explain Spirit',
    screenshotBase64: 'data:image/png;base64,AAAA',
    enableGeminiSearch: true,
    fetchImpl: async (url, opts) => {
      assert.ok(url.includes('gemini-2.5-flash:generateContent'));
      const payload = JSON.parse(opts.body);
      assert.ok(payload.tools?.[0]?.google_search);
      assert.equal(payload.contents[0].parts.length, 2);
      return mockJsonResponse({ candidates: [{ content: { parts: [{ text: 'Spirit reserves persistent buffs.' }] } }] });
    },
  });
  assert.equal(gOut.text, 'Spirit reserves persistent buffs.');

  // Anthropic with screenshot
  const aOut = await callAiProvider({
    provider: 'anthropic',
    apiKey: 'sk-ant-test',
    model: 'claude-sonnet-4-5-20250929',
    systemPrompt: 'PoE2 only',
    userPrompt: 'Check item',
    screenshotBase64: 'data:image/png;base64,BBBB',
    fetchImpl: async (_url, opts) => {
      const payload = JSON.parse(opts.body);
      assert.equal(payload.messages[0].content[0].type, 'image');
      return mockJsonResponse({ content: [{ type: 'text', text: 'Great bow!' }] });
    },
  });
  assert.equal(aOut.text, 'Great bow!');

  // OpenAI reasoning model omits temperature
  const oOut = await callAiProvider({
    provider: 'openai',
    apiKey: 'sk-test',
    model: 'o3-mini',
    systemPrompt: 'PoE2 only',
    userPrompt: 'How do Waystones work?',
    fetchImpl: async (_url, opts) => {
      const payload = JSON.parse(opts.body);
      assert.equal(payload.temperature, undefined);
      return mockJsonResponse({ choices: [{ message: { content: 'Waystones open Atlas maps.' } }] });
    },
  });
  assert.equal(oOut.text, 'Waystones open Atlas maps.');
});

test('Local BYOK Hub API end-to-end: settings, live model fetch, KB save, and Waystone parse', async () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-'));
  const mockFetch = async (url) => {
    if (String(url).includes('api.openai.com/v1/models')) {
      return mockJsonResponse({ data: [{ id: 'gpt-4o-mini', created: 100 }] });
    }
    if (String(url).includes('api.openai.com/v1/chat/completions')) {
      return mockJsonResponse({ choices: [{ message: { content: '**TL;DR:** Test PoE2 answer.' } }] });
    }
    return mockJsonResponse({}, 404);
  };

  const { server } = createLocalHubServer({
    dataDir: tmpData,
    fetchImpl: mockFetch,
    tradeClient: {
      matchItemMods: async (item) => item,
      getLeagues: async () => [{ id: 'Conquerors of Wraeclast', text: 'Conquerors of Wraeclast' }],
      search: async () => ({ total: 0, listings: [] }),
    },
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    // Save OpenAI key & provider (explicitly switches to Direct API mode)
    const saveRes = await fetch(`${base}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ aiMode: 'api', aiProvider: 'openai', apiKey: 'sk-local-test-1234', aiModel: 'gpt-4o-mini' }),
    }).then((r) => r.json());
    assert.equal(saveRes.settings.aiMode, 'api');
    assert.equal(saveRes.settings.aiProvider, 'openai');
    assert.equal(saveRes.settings.aiReady, true);
    assert.equal(saveRes.settings.keyStatus.openai.hasKey, true);

    // Fetch live models using saved key
    const modRes = await fetch(`${base}/api/providers/models`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'openai', apiKey: '__KEEP__' }),
    }).then((r) => r.json());
    assert.equal(modRes.ok, true);
    assert.equal(modRes.models[0].id, 'gpt-4o-mini');

    // Ask AI -> calls OpenAI
    const askRes = await fetch(`${base}/api/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'How does Delirium Instilling work in PoE2?' }),
    }).then((r) => r.json());
    assert.equal(askRes.ok, true);
    assert.equal(askRes.provider, 'openai');
    assert.ok(askRes.answer.includes('Test PoE2 answer'));

    // Save note to Personal KB
    const kbRes = await fetch(`${base}/api/kb/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'My Custom Note', body: 'Always cap honour res.', zone: 'Trial of the Sekhemas' }),
    }).then((r) => r.json());
    assert.equal(kbRes.ok, true);
    assert.equal(kbRes.entry.sourceFile, 'personal_notes.md');
  } finally {
    server.close();
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('Waystone Danger & Client.txt parsers work cleanly in public edition', () => {
  const ws = parsePoe2Item(`Item Class: Waystones
Rarity: Rare
Grim Vault
Waystone (Tier 15)
--------
Waystone Tier: 15
Waystone Drop Chance: +310%
--------
Item Level: 81
--------
Players cannot Regenerate Life, Mana or Energy Shield
30% increased Monster Pack Size`);
  const danger = evaluateWaystoneDanger(ws, ['cannot reg']);
  assert.equal(danger.dangerous, true);

  assert.equal(parseZoneFromLine('[INFO Client 1] [LOADING SCREEN] (The Jade Isles) Duration = 1.2s'), 'The Jade Isles');
  assert.deepEqual(
    parseCharacterLevelLine('2026/12/11 20:48:12 74375984 3ef23181 [INFO Client 47212] : HeroName (Huntress) is now level 12'),
    { name: 'HeroName', className: 'Huntress', level: 12 }
  );
});

test('Local Agent Inbox (No API Key Mode): creates per-question folder with media, exposes Agent API, and watches answers/', async () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-agent-'));
  const inboxDir = path.join(tmpData, 'my-inbox');
  const answersDir = path.join(tmpData, 'my-answers');

  const { server, agentInbox } = createLocalHubServer({
    dataDir: tmpData,
    watchAnswers: false,
    tradeClient: { matchItemMods: async (i) => i, getLeagues: async () => [], search: async () => ({ total: 0, listings: [] }) },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  agentInbox.configure({ apiBaseUrl: base });

  try {
    // 1. Agent configures custom inbox & answers folder via API
    const cfgRes = await fetch(`${base}/api/agent/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ aiMode: 'agent-inbox', agentInboxDir: inboxDir, agentAnswersDir: answersDir }),
    }).then((r) => r.json());
    assert.equal(cfgRes.ok, true);
    assert.ok(fs.existsSync(path.join(inboxDir, 'AGENT_INSTRUCTIONS.md')));

    // 2. Agent reads instructions endpoint (including PoE2 Search Playbook & MCP search plugin recommendations)
    const instRes = await fetch(`${base}/api/agent/instructions`).then((r) => r.json());
    assert.equal(instRes.ok, true);
    assert.ok(instRes.agentGuides.claude && instRes.agentGuides.antigravity && instRes.agentGuides.codex);
    assert.ok(instRes.searchPlaybook?.trustedPoe2Domains?.includes('poe2db.tw'));
    assert.ok(instRes.searchPlaybook?.recommendedMcpPlugins?.some((p) => /Tavily/i.test(p.name)));

    // 3. User asks a question with screenshot, item & voice — NO API key needed!
    const askRes = await fetch(`${base}/api/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question: 'Is this bow good for Act 5 Oriath?',
        zone: 'Oriath Harbour',
        itemText: 'Item Class: Bows\nRarity: Rare\nTest Bow',
        screenshotBase64: 'data:image/png;base64,iVBORw0KGgo=',
        audioBase64: 'data:audio/webm;base64,GkXfoA==',
      }),
    }).then((r) => r.json());
    assert.equal(askRes.ok, true);
    assert.equal(askRes.queuedToInbox, true);
    assert.ok(askRes.questionId);

    const qFolder = path.join(inboxDir, 'questions', askRes.questionId);
    assert.ok(fs.existsSync(path.join(qFolder, 'question.json')));
    assert.ok(fs.existsSync(path.join(qFolder, 'question.md')));
    assert.ok(fs.existsSync(path.join(qFolder, 'item.txt')));
    assert.ok(fs.existsSync(path.join(qFolder, 'screenshot.png')));
    assert.ok(fs.existsSync(path.join(qFolder, 'voice.webm')));

    // 4. Agent drops an answer file into answersDir -> watcher picks it up & auto-saves to KB!
    let receivedEvent = null;
    agentInbox.once('answer', (rec) => { receivedEvent = rec; });
    fs.writeFileSync(
      path.join(answersDir, `${askRes.questionId}.json`),
      JSON.stringify({
        questionId: askRes.questionId,
        title: 'Act 5 Bow Upgrade Check',
        tldr: 'Solid leveling bow for Oriath.',
        answer: '- Good physical rolls for Act 5 Oriath.',
        agentName: 'Test Agent',
        saveToKb: true,
      }),
      'utf8'
    );
    const delivered = agentInbox.scanAnswersFolder();
    assert.equal(delivered.length, 1);
    assert.equal(receivedEvent?.agentName, 'Test Agent');

    const kbRes = await fetch(`${base}/api/kb`).then((r) => r.json());
    assert.ok(kbRes.entries.some((e) => e.heading === 'Act 5 Bow Upgrade Check'));
  } finally {
    server.close();
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('Public repository hygiene check: zero private squad URLs, passphrases, or personal paths leaked', () => {
  const crypto = require('crypto');
  // SHA-256 digests of forbidden private tokens/URLs/names (zero private strings in public source)
  const forbiddenDigests = [
    { label: 'private-hub-host', len: 31, sha256: '9aaf6a5ba5dc1d02b8572090d85b4600e0c49628283f9cea730881a5697dbb4c' },
    { label: 'private-squad-slug', len: 10, sha256: '6eb7dddd2fd662e68660366702c342993547ebefebac6c84eb11c4a298b7d37d' },
    { label: 'private-internal-file', len: 14, sha256: '26d62682d81c3673e9fd2164eaa8e8ef2ffbb42b07ae0784bde310e60b87c795' },
    { label: 'private-org-name', len: 22, sha256: '0a684608e2fbdf249d8bdf28eae202c63ac0529b4256d6e725c5407d7ddc99f5' },
    { label: 'private-owner-env', len: 11, sha256: '60cb5b44c4eaedbb0adee15ac4055c53e83eb87590ee3330a3fffa308c271c2c' },
    { label: 'private-author-tag', len: 10, sha256: '4c46b74ab5a81f2a64419b0dbffd86e0b4c3f8885ff2ec76775f4732583ab47a' },
  ];
  const uniqueLens = [...new Set(forbiddenDigests.map((d) => d.len))];
  const digestSet = new Map(forbiddenDigests.map((d) => [d.sha256, d.label]));

  const filesToScan = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', 'dist', '.git', 'data'].includes(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(js|json|html|css|md)$/i.test(entry.name) && entry.name !== 'public-edition.test.js') {
        filesToScan.push(full);
      }
    }
  }
  walk(ROOT);

  for (const f of filesToScan) {
    const lower = fs.readFileSync(f, 'utf8').toLowerCase();
    // Quick token/phrase window check over word/identifier boundaries
    const starts = [0];
    for (let i = 1; i < lower.length; i++) {
      const prev = lower.charCodeAt(i - 1);
      const cur = lower.charCodeAt(i);
      const isAlphaNum = (c) => (c >= 97 && c <= 122) || (c >= 48 && c <= 57);
      if (!isAlphaNum(prev) && isAlphaNum(cur)) starts.push(i);
    }
    for (const pos of starts) {
      for (const len of uniqueLens) {
        if (pos + len > lower.length) continue;
        const slice = lower.slice(pos, pos + len);
        const h = crypto.createHash('sha256').update(slice).digest('hex');
        assert.ok(
          !digestSet.has(h),
          `Public repo hygiene violation (${digestSet.get(h)}) found in ${path.relative(ROOT, f)}`
        );
      }
    }
  }
});

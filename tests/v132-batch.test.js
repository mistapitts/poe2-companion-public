const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
require('./helpers/isolated-env');

const { AgentInboxManager } = require('../hub/agent-inbox');
const { createLocalHubServer } = require('../hub/server');
const { buildTradeSearchUrl } = require('../hub/pob-parser');
const { resolveTradeBrowserInfo } = require('../overlay/trade-browser');
const {
  stripPoE2MarkupBraces,
  writeOrMergeBuildFile,
} = require('../overlay/build-planner-export');

test('v1.3.2 Public: Trade Search URL embeds PoE 2 stat/equipment/price filters & defaults to normal browser', () => {
  const url = buildTradeSearchUrl({
    league: 'Conquerors of Wraeclast',
    category: 'armour.chest',
    title: '450+ ES & +50 Spirit Robe',
    targetMods: [
      { template: '+# to Spirit', min: 50 },
      { template: '+#% to Fire Resistance', min: 25 },
    ],
    maxPrice: 150,
    priceCurrency: 'exalted',
  });
  const prefix = 'https://www.pathofexile.com/trade2/search/poe2/Conquerors%20of%20Wraeclast/';
  assert.ok(url.startsWith(prefix));
  assert.equal(url.includes('?q='), false);
  const token = url.slice(prefix.length).replace(/-/g, '+').replace(/_/g, '/');
  const query = JSON.parse(zlib.gunzipSync(Buffer.from(token, 'base64')).toString('utf8'));
  assert.equal(query.filters.equipment_filters.filters.es.min, 450);
  assert.equal(query.filters.trade_filters.filters.price.max, 150);
  assert.ok(query.stats[0].filters.some((f) => f.id === 'explicit.stat_3981240776'));
  assert.equal(resolveTradeBrowserInfo().mode, 'system');
});

test('v1.3.2 Public: Build Planner Export create & merge with .bak backup', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-bp-'));
  try {
    assert.equal(stripPoE2MarkupBraces('Keep {Spirit} clean').includes('{'), false);
    const created = writeOrMergeBuildFile({
      mode: 'new',
      buildName: 'Public Starter Plan',
      fullBuildObj: {
        name: 'Public Starter Plan',
        ascendancy: 'Amazon',
        author: 'PoE2 Companion',
        description: '',
        passives: [],
        skills: [],
        inventory_slots: [],
      },
      addedEntries: {
        passives: [{ id: 'p_1', weapon_set: 0, additional_text: 'Life node' }],
        items: [{ inventory_id: 'BodyArmour', slot_x: 0, additional_text: 'High ES chest' }],
      },
      customDir: tmpDir,
    });
    assert.equal(created.ok, true);

    const merged = writeOrMergeBuildFile({
      mode: 'merge',
      targetFileName: created.fileName,
      addedEntries: {
        passives: [{ id: 'p_2', weapon_set: 0, additional_text: 'Crit node' }],
      },
      customDir: tmpDir,
    });
    assert.equal(merged.ok, true);
    assert.ok(fs.existsSync(merged.backupPath));
    const finalDoc = JSON.parse(fs.readFileSync(created.filePath, 'utf8'));
    assert.equal(finalDoc.passives.length, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v1.3.2 Public: AgentInboxManager single-inbox vs per-feature routing and multi-folder answer watching', async () => {
  const baseTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-agent-routing-'));
  const defaultRoot = path.join(baseTmp, 'default-inbox');
  const coachRoot = path.join(baseTmp, 'coach-inbox');
  const shopperRoot = path.join(baseTmp, 'shopper-inbox');

  try {
    const mgr = new AgentInboxManager({
      inboxDir: defaultRoot,
      singleInbox: true,
      apiBaseUrl: 'http://127.0.0.1:4899',
    });

    const q1 = mgr.createQuestion({ feature: 'askAi', question: 'Where is Una lute?' });
    const q2 = mgr.createQuestion({ feature: 'buildCoach', question: 'Best support for Lightning Spear?' });
    assert.equal(q1.inboxDir, defaultRoot);
    assert.equal(q2.inboxDir, defaultRoot);
    assert.equal(mgr.listQuestions({ status: 'open', feature: 'askAi' }).length, 1);
    assert.equal(mgr.listQuestions({ status: 'open', feature: 'buildCoach' }).length, 1);

    const inst = mgr.configure({
      singleInbox: false,
      featureInboxes: {
        buildCoach: coachRoot,
        upgradeShopper: shopperRoot,
      },
    });
    assert.equal(inst.singleInbox, false);
    assert.equal(inst.featureRoutes.buildCoach.inboxDir, coachRoot);
    assert.equal(inst.featureRoutes.askAi.inboxDir, defaultRoot);
    assert.ok(fs.existsSync(path.join(coachRoot, 'AGENT_INSTRUCTIONS.md')));

    const qCoach = mgr.createQuestion({ feature: 'buildCoach', question: 'Compare Primal Armament vs Volt' });
    const qAsk = mgr.createQuestion({ feature: 'askAi', question: 'What drops from Crowbell?' });
    assert.equal(qCoach.inboxDir, coachRoot);
    assert.equal(qAsk.inboxDir, defaultRoot);
    assert.ok(fs.existsSync(path.join(coachRoot, 'questions', qCoach.id, 'question.json')));

    const deliveredEvents = [];
    mgr.on('answer', (rec) => deliveredEvents.push(rec));
    fs.writeFileSync(
      path.join(coachRoot, 'answers', `${qCoach.id}.json`),
      JSON.stringify({
        questionId: qCoach.id,
        title: 'Support Comparison',
        answer: 'Primal Armament wins on raw hit DPS.',
        agentName: 'Coach Agent',
      }),
      'utf8'
    );
    const delivered = mgr.scanAnswersFolder();
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].questionId, qCoach.id);
    assert.equal(delivered[0].feature, 'buildCoach');
    assert.equal(deliveredEvents.length, 1);

    const updated = mgr.getQuestion(qCoach.id);
    assert.equal(updated.status, 'answered');
  } finally {
    fs.rmSync(baseTmp, { recursive: true, force: true });
  }
});

test('v1.3.2 Public: Local Hub HTTP API persists per-feature inbox settings and filters GET /api/agent/questions?feature=', async () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-srv-'));
  const coachDir = path.join(tmpData, 'coach-box');
  fs.writeFileSync(path.join(tmpData, 'settings.json'), JSON.stringify({
    agentInboxDir: path.join(tmpData, 'main-box'),
    agentAnswersDir: path.join(tmpData, 'answers'),
  }));
  const { server } = createLocalHubServer({
    dataDir: tmpData,
    watchAnswers: false,
    fetchImpl: async () => ({ ok: false, status: 503, text: async () => '', json: async () => ({}) }),
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const cfgRes = await fetch(`${baseUrl}/api/agent/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        aiMode: 'agent-inbox',
        agentInboxDir: path.join(tmpData, 'main-box'),
        agentSingleInbox: false,
        agentFeatureInboxes: { buildCoach: coachDir },
      }),
    }).then((r) => r.json());

    assert.equal(cfgRes.ok, true);
    assert.equal(cfgRes.settings.agentSingleInbox, false);
    assert.equal(cfgRes.settings.agentFeatureInboxes.buildCoach, coachDir);

    const askRes = await fetch(`${baseUrl}/api/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'How do I unlock Salvage Bench in Act 1?', itemText: 'Dummy item to bypass KB' }),
    }).then((r) => r.json());
    assert.equal(askRes.queuedToInbox, true);

    const coachRes = await fetch(`${baseUrl}/api/build/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        build: { characterName: 'TestExile', level: 25, className: 'Huntress', stats: {}, items: [], skills: [] },
        question: 'Should I respec into evasion?',
      }),
    }).then((r) => r.json());
    assert.equal(coachRes.ok, true);
    assert.equal(coachRes.modelLabel, 'Local Agent Inbox');

    const onlyCoach = await fetch(`${baseUrl}/api/agent/questions?status=open&feature=buildCoach`).then((r) => r.json());
    assert.equal(onlyCoach.questions.length, 1);
    assert.equal(onlyCoach.questions[0].inboxDir, path.resolve(coachDir));

    const onlyAsk = await fetch(`${baseUrl}/api/agent/questions?status=open&feature=askAi`).then((r) => r.json());
    assert.equal(onlyAsk.questions.length, 1);
    assert.equal(onlyAsk.questions[0].inboxDir, path.resolve(path.join(tmpData, 'main-box')));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

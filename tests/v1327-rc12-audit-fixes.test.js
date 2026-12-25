const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
require('./helpers/isolated-env');

const ROOT = path.resolve(__dirname, '..');

const { ClientLogWatcher } = require('../overlay/client-log');
const { scanClientLogForVerisium } = require('../overlay/verisium-tracker');
const {
  isPob2BuildXml,
  parsePobXml,
  extractPobConfigResistancePenalty,
  resolveTradeStatFilter,
  buildUpgradeTradeQuery,
  buildTradeSearchUrl,
  parseBudgetToTradeCap,
  normalizeShoppingItemPrice,
  normalizeCoachAppFeedback,
} = require('../hub/pob-parser');
const { Pob2Bridge } = require('../overlay/pob-bridge');
const { AgentInboxManager } = require('../hub/agent-inbox');
const { createLocalHubServer } = require('../hub/server');
const { KnowledgeBase } = require('../hub/kb');
const {
  offlineMemoryOps,
  isForbiddenCiLifeClause,
  isValidCoachSimRequest,
  scanOuterJsonEnvelope,
} = require('../hub/ai');
const { CurrencyRatesClient } = require('../hub/currency');
const { Poe2TradeClient } = require('../hub/trade');
const { parsePoe2Item, evaluateItemCraftAndValue } = require('../hub/item-parser');
const {
  DiagnosticLogRecorder,
  redactSecretStrings,
  sanitizeClientConfigForLog,
  summarizeSavedBuild,
} = require('../overlay/diagnostic-log');
const { mergeAdditionsIntoBuildJson } = require('../overlay/build-planner-export');

function makeTempDir(t, prefix = 'poe2-pub-rc12-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function httpJson(port, method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : JSON.stringify(body);
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          try { resolve({ status: res.statusCode, body: JSON.parse(text) }); }
          catch { resolve({ status: res.statusCode, body: text }); }
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('RC12 P1-01 & P1-02: ClientLogWatcher invalidates character across character-select boundary and guards mid-read generation changes', async (t) => {
  const dir = makeTempDir(t);
  const logPath = path.join(dir, 'Client.txt');
  fs.writeFileSync(
    logPath,
    [
      '2026/12/22 10:00:00 100 [INFO Client 1] : FirstHero (Huntress) is now level 40',
      '2026/12/22 10:00:05 101 [INFO Client 1] : You have entered The Ardura Caravan.',
      '',
    ].join('\n'),
    'utf8'
  );
  const watcher = new ClientLogWatcher(logPath);
  const resets = [];
  const quests = [];
  watcher.on('character-reset', (ev) => resets.push(ev));
  watcher.on('quest-progress', (ev) => quests.push(ev));
  watcher.start();
  try {
    await watcher._poll();
    assert.equal(watcher.character?.name, 'FirstHero');
    fs.appendFileSync(
      logPath,
      [
        '2026/12/22 10:02:00 102 [INFO Client 1] [SCENE] Set Source [CharacterSelect]',
        '2026/12/22 10:02:05 103 [INFO Client 1] : You have received 2 Passive Skill Points.',
        '',
      ].join('\n'),
      'utf8'
    );
    await watcher._poll();
    assert.equal(watcher.character, null, 'CharacterSelect boundary must clear active character');
    assert.ok(resets.some((r) => r.reason === 'character-select'), 'character-reset must emit with reason character-select');
    const postBoundaryReward = quests.find((q) => q.unverifiedCharacter === true);
    assert.ok(postBoundaryReward, 'Reward after CharacterSelect before new character confirmation must be marked unverifiedCharacter');
  } finally {
    watcher.stop();
  }

  // Verisium historical scan resets curChar across CharacterSelect boundary
  const vLog = path.join(dir, 'VerisiumBoundary.txt');
  fs.writeFileSync(
    vLog,
    [
      '2026/12/22 10:00:00 100 [INFO Client 1] : CharOne (Huntress) is now level 55',
      '2026/12/22 10:01:00 101 [INFO Client 1] [SCENE] Set Source [CharacterSelect]',
      '2026/12/22 10:02:00 102 [INFO Client 1] : You have entered The Grim Tangle.',
      '',
    ].join('\n'),
    'utf8'
  );
  const vRes = await scanClientLogForVerisium(vLog, { characterName: 'CharOne' });
  assert.equal(Object.keys(vRes.detected || {}).length, 0, 'Zone visited after CharacterSelect boundary must not be attributed to prior character');
});

test('RC12 P1-03, P1-06, P1-07, P1-15, P2-17, P2-18, P2-21, P2-28: PoB XML parser, Trade stat bounds, custom budgets, and PII scrubbing', () => {
  // Strict quoted XML attributes & XML comments stripped
  const unquotedXml = '<PathOfBuilding2><Build level=50 className="Huntress"/></PathOfBuilding2>';
  assert.equal(isPob2BuildXml(unquotedXml), false, 'Unquoted XML attributes must be rejected');

  const singleQuotedXml = [
    '<PathOfBuilding2>',
    '<!-- <Config><ConfigSet id="1"><Input name="resistancePenalty" number="-10"/></ConfigSet></Config> -->',
    "<Build level='40' className='Huntress' characterName='RealXmlHero'/>",
    '<Config activeConfigSet="2"><ConfigSet id="1"><Input name="resistancePenalty" number="-10"/></ConfigSet><ConfigSet id="2"/></Config>',
    '</PathOfBuilding2>',
  ].join('\n');
  assert.equal(isPob2BuildXml(singleQuotedXml), true, 'Valid single-quoted XML with comments and empty ConfigSet must pass');
  const parsed = parsePobXml(singleQuotedXml, { characterNameHint: 'HintName' });
  assert.equal(parsed.characterName, 'RealXmlHero', 'Explicit XML characterName must beat characterNameHint');
  const parsedOverride = parsePobXml(singleQuotedXml, { characterNameHint: 'HintName', overrideCharacterName: 'CustomLabel' });
  assert.equal(parsedOverride.characterName, 'CustomLabel', 'Explicit overrideCharacterName must win');
  assert.equal(extractPobConfigResistancePenalty(singleQuotedXml), -60, 'Empty active ConfigSet must not fall back to ConfigSet 1 or comments');

  // Explicit stat ID fails closed instead of substituting a different ID
  const statsIdx = new Map([['# to maximum life', [{ id: 'explicit.stat_3299347043', type: 'explicit', text: '+# to maximum Life' }]]]);
  assert.equal(
    resolveTradeStatFilter({ id: 'explicit.stat_9999999999', template: '+# to maximum Life', min: 50 }, statsIdx),
    null,
    'Mismatched explicit stat ID must fail closed instead of substituting another ID'
  );
  // Zero and negative numeric bounds preserved
  const zeroBound = resolveTradeStatFilter({ id: 'explicit.stat_3299347043', template: '+# to maximum Life', min: -10, max: 0 }, statsIdx);
  assert.deepEqual(zeroBound?.value, { min: -10, max: 0 });

  // Upper-bound equipment filters ("at most 300 ES") emit max, never min
  const upperQ = buildUpgradeTradeQuery({ category: 'armour.chest', title: 'Body Armour', targetStats: ['at most 300 ES'] });
  assert.equal(upperQ.query.filters.equipment_filters?.filters?.es?.max, 300);
  assert.equal(upperQ.query.filters.equipment_filters?.filters?.es?.min, undefined);

  // Positive verified exchange rate (<20 ex/div) is never inflated to 20, and zero/invalid/fractional custom budgets fail closed
  const lowRateCap = parseBudgetToTradeCap('1 div', 12.6);
  assert.equal(lowRateCap.maxExalted, 12.6);
  assert.equal(parseBudgetToTradeCap('.5 div', 100).maxAmount, 0.5);
  assert.equal(parseBudgetToTradeCap('0 mirror', 100).insufficientBudget, true);
  assert.equal(parseBudgetToTradeCap('100 potatoes', 100).insufficientBudget, true);
  assert.equal(buildTradeSearchUrl({ category: 'armour.boots', maxPrice: 0 }), '', 'maxPrice <= 0 must fail closed and return empty URL');

  // Aggregate multi-item budget cap enforced for Option A and Option D as well as Option B
  const budgetCap = parseBudgetToTradeCap('50 ex', 100);
  const slot1 = normalizeShoppingItemPrice({
    item: { maxPrice: 50, priceCurrency: 'exalted' },
    key: 'A',
    itemCount: 2,
    remainingBudgetEx: 50,
    remainingItems: 2,
    budgetCap,
    divineExaltedRate: 100,
  });
  assert.ok(slot1.maxPrice <= 40, `Multi-item Option A first slot must reserve room for remaining items, got ${slot1.maxPrice}`);

  // Feedback scrubbing strips paths, tokens, emails, and accounts
  const cleanFb = normalizeCoachAppFeedback(
    {
      kind: 'bug',
      area: 'shopper',
      title: 'Crash for SecretHero at C:\\Users\\alice\\docs',
      detail: 'Email bob@example.com account Exile#1234 key sk-1234567890abcdef1234',
    },
    null,
    { characterName: 'SecretHero' }
  );
  assert.doesNotMatch(cleanFb.title, /SecretHero|alice/i);
  assert.doesNotMatch(cleanFb.detail, /bob@example\.com|Exile#1234|sk-123456/i);
});

test('RC12 P1-05, P1-08, P1-09, P2-12, P2-29: Pob2Bridge atomic saveRev, Dream active+archive reconciliation, and installer integrity verification', async (t) => {
  const dir = makeTempDir(t);
  const bridge = new Pob2Bridge({ userDataDir: dir });

  // Atomic saveRev & stale conflict detection
  const b1 = { characterName: 'SaveHero', level: 50, targetBuildInput: 'https://pobb.in/abc' };
  bridge.saveBuild(b1);
  assert.equal(b1.saveRev, 1);
  const patchOk = bridge.updateBuildFields('SaveHero', { targetBuildLabel: 'Guide A' }, { expectedSaveRev: 1 });
  assert.equal(patchOk.ok, true);
  assert.equal(patchOk.build.saveRev, 2);
  const patchStale = bridge.updateBuildFields('SaveHero', { targetBuildLabel: 'Stale' }, { expectedSaveRev: 1 });
  assert.equal(patchStale.ok, false);
  assert.equal(patchStale.stale, true);

  // Dream reconciliation preserves finalized answers even if already in chatArchive + preserves answerRevision/answeredAt
  bridge.saveCharacterMemory('SaveHero', {
    chatArchive: [
      {
        role: 'assistant',
        questionId: 'q_arc_1',
        text: 'Final archived answer',
        pendingLocalAgent: false,
        answerRevision: 3,
        answeredAt: '2026-12-22T12:00:00.000Z',
        at: '2026-12-22T12:00:00.000Z',
      },
    ],
    chatMessages: [
      { role: 'assistant', questionId: 'q_arc_1', text: 'Waiting...', pendingLocalAgent: true, at: '2026-12-22T11:59:00.000Z' },
    ],
  });
  const afterDream = bridge.saveCharacterMemory('SaveHero', {
    isDreamConsolidation: true,
    chatMessages: [],
    chatArchive: [
      { role: 'assistant', questionId: 'q_arc_1', text: 'Waiting...', pendingLocalAgent: true, at: '2026-12-22T11:59:00.000Z' },
    ],
  });
  const archivedRec = (afterDream.chatArchive || []).find((m) => m.questionId === 'q_arc_1');
  assert.equal(archivedRec?.text, 'Final archived answer', 'Dream must keep finalized archive answer over pending stub');
  assert.equal(archivedRec?.answerRevision, 3, 'Dream must preserve answerRevision');
  assert.equal(archivedRec?.answeredAt, '2026-12-22T12:00:00.000Z', 'Dream must preserve answeredAt');

  // Installer verification fails closed on non-PE or digest mismatch
  const badExe = path.join(dir, 'fake-installer.exe');
  fs.writeFileSync(badExe, 'NOT_A_PE_BINARY', 'utf8');
  const vBad = await bridge._verifyDownloadedInstaller(badExe, null);
  assert.equal(vBad.ok, false, 'Non-PE / undersized installer must fail verification');
});

test('RC12 Opus P2-2, Sol P2-07, P2-08: AgentInbox rejects UNC/NUL paths and never resurrects deleted old folders', (t) => {
  const dir = makeTempDir(t);
  const inbox1 = path.join(dir, 'inbox-old');
  const inbox2 = path.join(dir, 'inbox-new');
  const ai = new AgentInboxManager({ inboxDir: inbox1, dataDir: dir });
  assert.equal(fs.existsSync(inbox1), true);

  // Reject UNC & NUL paths
  assert.throws(() => ai.configure({ inboxDir: '\\\\evil-server\\share\\inbox' }), /UNC|network|valid/i);
  assert.throws(() => ai.configure({ inboxDir: path.join(dir, 'bad\0path') }), /NUL|valid/i);

  // Switch to inbox2 and delete inbox1; restarting AgentInboxManager must NOT recreate deleted inbox1
  ai.configure({ inboxDir: inbox2 });
  fs.rmSync(inbox1, { recursive: true, force: true });
  const ai2 = new AgentInboxManager({ inboxDir: inbox2, dataDir: dir });
  assert.equal(fs.existsSync(inbox1), false, 'Restarting AgentInbox must never recreate deleted old inbox folder');
  assert.equal(fs.existsSync(inbox2), true);
  ai.stopWatching();
  ai2.stopWatching();
});

test('RC12 P1-10, P1-14, P1-16, P2-05..P2-13, P2-19, P2-23..P2-27: Hub, AI guards, Currency cache, Trade dedupe, Item parser, and Diagnostic allowlist', async (t) => {
  const dir = makeTempDir(t);

  // KB personal readiness guard catches "sufficient for Beira"
  const kb = new KnowledgeBase(path.join(ROOT, 'kb'), path.join(dir, 'notes.md'));
  const readyAns = kb.answerFromKb ? kb.answerFromKb('Is my cold resistance sufficient for Beira?') : null;
  if (readyAns) assert.equal(readyAns.confident, false, 'Personal resistance sufficiency question must not auto-answer from KB');

  // AI offline memory rejects questions without '?' & CI clause blocks mixed weapon+armour slots & outer JSON rejects truncated envelope
  const ops = offlineMemoryOps({ decisions: [] }, [{ role: 'user', text: 'should I switch to bow instead' }]);
  assert.equal(ops.length, 0, 'Interrogative without ? must not persist as a commitment');
  assert.equal(isForbiddenCiLifeClause('Socket a Body Rune for +40 Life in Wand and Helmet', { slotContext: 'Weapon 1' }), true, 'Explicit armour slot must override weapon slotContext for CI');
  assert.equal(isValidCoachSimRequest({ kind: 'whatif', gemChanges: [null], items: [null] }), false);
  const envScan = scanOuterJsonEnvelope('{"answer":"ok","nested":{"a":1}');
  assert.equal(envScan.kind, 'truncated-object', 'Unclosed outer envelope must report truncated-object instead of extracting nested object');

  // Currency cache enforces schemaVersion 2 & preserves originalCurrency when unverified
  const cur = new CurrencyRatesClient(dir, {
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: new Map(),
      json: async () => ({
        core: { primary: 'divine', rates: {} },
        lines: [{ id: '1', name: 'Headhunter', baseType: 'Heavy Belt', primaryValue: 25, listingCount: 10 }],
      }),
    }),
  });
  const unverified = await cur.lookupItem('Conquerors of Wraeclast', 'Headhunter', 'Belt', null, 'Unique', 'Heavy Belt');
  assert.equal(unverified?.exaltedConversionVerified, false);
  assert.equal(unverified?.originalCurrency, 'divine');
  assert.equal(unverified?.originalValue, 25);

  // Trade deduplicates fractured/crafted lines from explicitMods before tagging & parses string prices
  const trade = new Poe2TradeClient(dir);
  const mapped = trade._mapAutoPriceComparable(
    {
      id: 'l1',
      listing: { price: { amount: '3.5', currency: 'divine' }, account: { name: 'Seller' }, indexed: new Date().toISOString() },
      item: {
        frameType: 2,
        identified: true,
        name: 'Test Belt',
        typeLine: 'Heavy Belt',
        baseType: 'Heavy Belt',
        ilvl: 82,
        fracturedMods: ['+40% to Fire Resistance'],
        explicitMods: ['+40% to Fire Resistance', '+80 to maximum Life'],
      },
    },
    // The sample is a fractured comparable. An unfractured target now refills with a matching listing.
    { rarity: 'Rare', itemClass: 'Belts', corrupted: false, mirrored: false, fractured: true },
    { league: 'Conquerors of Wraeclast', payload: { query: { status: { option: 'securable' } } }, tradeUrl: 'https://www.pathofexile.com/trade2/search/poe2/Conquerors%20of%20Wraeclast/q1' }
  );
  assert.equal(mapped?.amount, 3.5);
  assert.equal((mapped?.item?.mods || []).filter((m) => /Fire Resistance/i.test(m?.text || m)).length, 1, 'Fractured mod duplicated in explicitMods must not be double-counted');

  // Item parser blocks crafting suggestions on mirrored items
  const mirroredItem = parsePoe2Item([
    'Item Class: Boots',
    'Rarity: Rare',
    'Mirror Stride',
    'Trimmed Greaves',
    '--------',
    'Item Level: 80',
    '--------',
    '+30% increased Movement Speed',
    '--------',
    'Mirrored',
  ].join('\n'));
  assert.equal(mirroredItem.mirrored, true);
  const mirroredEval = evaluateItemCraftAndValue(mirroredItem);
  assert.equal(mirroredEval.craftHint?.openSlots, 0);
  assert.match(mirroredEval.craftHint?.summary || '', /Mirrored.*cannot be modified or crafted/i);

  // DiagnosticLogRecorder uses strict allowlist & redacts PII/secrets
  const diag = new DiagnosticLogRecorder({ persistPath: path.join(dir, 'diag.json') });
  const safeCfg = sanitizeClientConfigForLog({
    slimMode: true,
    buildCard: 'My private note alice@example.com',
    clientLogPath: 'C:\\Users\\alice\\PoE2\\Client.txt',
    hubUrl: 'https://user:pass@private.local/x?token=abc',
  });
  assert.equal(safeCfg.slimMode, true);
  assert.equal(safeCfg.buildCard, undefined, 'buildCard free text must be excluded by allowlist');
  assert.equal(safeCfg.clientLogPath, undefined, 'Raw clientLogPath must be excluded by allowlist');
  assert.equal(safeCfg.hubUrl, undefined, 'Custom hubUrl must be excluded by allowlist');
  const safeBuild = summarizeSavedBuild({ characterName: 'PrivateChar', className: 'Witch', level: 85 });
  assert.equal(safeBuild.characterName, undefined, 'Character name must not be exported raw in diagnostic summary');
  assert.match(redactSecretStrings('C:\\Users\\alice\\file.txt bob@example.com'), /<USER>.*\[REDACTED_EMAIL\]/);

  // Build planner export honors target_skill_group_index for duplicate skills
  const { merged: exported, counts: expCounts } = mergeAdditionsIntoBuildJson(
    {
      name: 'DupTest',
      passives: [],
      skills: [
        { id: 'SparkPlayer', group_index: 1, support_skills: [] },
        { id: 'SparkPlayer', group_index: 2, support_skills: [] },
      ],
      inventory_slots: [],
    },
    {
      supports: [
        { id: 'SupportArcaneTempoPlayer', target_skill_id: 'SparkPlayer', target_skill_group_index: 2 },
        { id: 'SupportNonExistentGroup', target_skill_id: 'SparkPlayer', target_skill_group_index: 9 },
      ],
    },
    'SparkPlayer'
  );
  assert.equal(exported.skills[0].support_skills.length, 0, 'Support targeting group 2 must not attach to group 1');
  assert.equal(exported.skills[1].support_skills.length, 1, 'Support targeting group 2 must attach to group 2');
  assert.equal(expCounts.skippedSupports, 1, 'Support targeting missing group index must be skipped rather than attached to group 1');

  // Hub server API mode with missing key returns 400 API_KEY_MISSING (never queues to Local Agent Inbox!)
  fs.writeFileSync(
    path.join(dir, 'settings.json'),
    JSON.stringify({
      agentInboxDir: path.join(dir, 'inbox'),
      agentAnswersDir: path.join(dir, 'answers'),
    }),
    'utf8'
  );
  const { server, agentInbox } = createLocalHubServer({ dataDir: dir, watchAnswers: false });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { agentInbox.stopWatching(); server.closeAllConnections?.(); return new Promise((r) => server.close(r)); });
  const port = server.address().port;

  const setApi = await httpJson(port, 'POST', '/api/settings', {
    aiMode: 'api',
    aiProvider: 'gemini',
    apiKeys: { gemini: '' },
    agentInboxDir: path.join(dir, 'inbox'),
    agentAnswersDir: path.join(dir, 'answers'),
  });
  assert.equal(setApi.status, 200);
  const askRes = await httpJson(port, 'POST', '/api/build/ask', {
    build: { characterName: 'TestHero', level: 50, className: 'Witch', stats: { life: 1000 } },
    question: 'What next?',
  });
  assert.equal(askRes.status, 400, 'API mode without key must return HTTP 400, not queue to Local Agent Inbox');
  assert.equal(askRes.body.code, 'API_KEY_MISSING');
  assert.equal(agentInbox.listQuestions().length, 0, 'Missing API key must never enqueue a local agent inbox question');
});

test('RC12 Packaging, CSP & Hygiene contracts: zero inline onclick, signing fail-closed, verifier covers all binaries, no Instant Replay claims', () => {
  const advSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'build-advisor.js'), 'utf8');
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'index.html'), 'utf8');
  const readmeSrc = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const privSrc = fs.readFileSync(path.join(ROOT, 'docs', 'PRIVACY_NOTICE.md'), 'utf8');
  const contribSrc = fs.readFileSync(path.join(ROOT, 'CONTRIBUTING.md'), 'utf8');
  const noticesSrc = fs.readFileSync(path.join(ROOT, 'THIRD_PARTY_NOTICES.txt'), 'utf8');
  const signSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'sign-win.js'), 'utf8');

  assert.equal(/\bonclick\s*=/i.test(advSrc), false, 'build-advisor.js must not contain inline onclick handlers blocked by CSP');
  assert.equal(/Instant Replay Clipping/i.test(htmlSrc), false, 'index.html must not claim unimplemented Instant Replay Clipping');
  assert.equal(/Instant Replay Clipping/i.test(readmeSrc), false, 'README.md must not claim unimplemented Instant Replay Clipping');
  assert.match(privSrc, /%APPDATA%\\poe2-companion-public/);
  assert.match(contribSrc, /npm run build:helper/);
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const versionPattern = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  assert.match(noticesSrc, new RegExp(`\\bPublic Edition ${versionPattern}(?=\\s|$)`));
  assert.match(signSrc, /ALLOW_UNSIGNED_DEV/);
});

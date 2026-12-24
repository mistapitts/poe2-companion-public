const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
require('./helpers/isolated-env');

const { DiagnosticLogRecorder } = require('../overlay/diagnostic-log');
const { parseVerisiumLine, scanClientLogForVerisium, matchRuneshapeTomeOcr, mergeVerisiumMaps } = require('../overlay/verisium-tracker');
const { NINJA_CATEGORIES } = require('../hub/currency');
const { createLocalHubServer } = require('../hub/server');

test('v1.3.5: DiagnosticLogRecorder strips all BYOK API keys, xAI, JWTs, paths & rawXml cleanly', () => {
  const rec = new DiagnosticLogRecorder();
  rec.record('renderer', 'tab:switch', { tab: 'guide' });
  rec.record('error', 'ask:failed', 'Error with sk-publicsecret1234567890 xai-publickey1234567890 eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc1234567890 and AIzaSyPublicKey1234567890123456');

  const { bundle, text, byteLength } = rec.buildBundle({
    appVersion: '1.3.5',
    edition: 'public',
    clientConfig: { apiKeys: { openai: 'sk-openai1234567890abcd' }, zoneGuideOptions: { enabled: true } },
    runtime: { currentZone: 'Mournful Cliffside' },
    savedBuild: { characterName: 'TestHero', rawXml: '<PathOfBuilding>HUGE</PathOfBuilding>' },
  });

  assert.equal(bundle.app.edition, 'public');
  assert.ok(!text.includes('sk-publicsecret1234567890'));
  assert.ok(!text.includes('xai-publickey1234567890'));
  assert.ok(!text.includes('eyJhbGciOiJIUzI1NiJ9'));
  assert.ok(!text.includes('sk-openai1234567890abcd'));
  assert.ok(!text.includes('AIzaSyPublicKey'));
  assert.ok(!text.includes('<PathOfBuilding>HUGE</PathOfBuilding>'));
  assert.ok(byteLength <= 110_000);
  assert.doesNotThrow(() => JSON.parse(text));
});

test('v1.3.5: Verisium tracker auto-detects Farrow NPC lines, honors manual_off, ignores chat & matches Tome OCR cleanly', async () => {
  const hit = parseVerisiumLine('2026/05/30 19:00:00 [INFO Client 1] Farrow: These inscriptions... I\'ve never laid eyes on them before.', 'The Grim Tangle');
  assert.equal(hit?.id, 'v_a1_grim_tangle');
  assert.equal(hit?.status, 'auto');

  const fake = parseVerisiumLine('2026/05/30 19:01:00 [INFO Client 1] #GlobalUser: Farrow: That\'s it! The last one!', 'Ogham Farmlands');
  assert.equal(fake, null);

  const merged = mergeVerisiumMaps(
    { v_a1_grim_tangle: { status: 'manual_off' } },
    { v_a1_grim_tangle: { status: 'auto' }, v_a1_vault: { status: 'auto' } }
  );
  assert.equal(merged.v_a1_grim_tangle.status, 'manual_off');
  assert.equal(merged.v_a1_vault.status, 'auto');

  const ocr = matchRuneshapeTomeOcr('Ancient Rune of Splinters\nAncient Rune of Decay - Undiscovered\nLost Catacombs');
  assert.ok(ocr.matched.some((m) => m.id === 'v_ar_splinters'));
  assert.ok(ocr.matched.some((m) => m.id === 'v_a1_vault'));
  assert.ok(!ocr.matched.some((m) => m.id === 'v_ar_decay'));
  assert.equal(matchRuneshapeTomeOcr('Verisium Anvil\nAlloy\nKalguuran').matched.length, 0);

  const tmpLog = path.join(os.tmpdir(), `poe2_pub_verisium_${Date.now()}.txt`);
  fs.writeFileSync(tmpLog, '2026/06/01 10:00:00 [INFO Client 1] [LOADING SCREEN] (Skull of the Titan) Duration = 1.0s\n2026/06/01 10:01:00 [INFO Client 1] Farrow: I\'d say we shouldn\'t linger too long here...\n', 'utf8');
  try {
    const res = await scanClientLogForVerisium(tmpLog);
    assert.equal(res.detected.v_a2_vault.status, 'visited');
  } finally {
    try { fs.unlinkSync(tmpLog); } catch {}
  }
});

test('v1.3.5: Public local server resolves Mournful Cliffside, prevents Pit/Grotto collisions, saves all 4 Agent Inbox screenshots & enforces local token on dictation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-v135-'));
  const token = 'test-local-session-token';
  fs.writeFileSync(
    path.join(tmpDir, 'settings.json'),
    JSON.stringify({ aiMode: 'agent-inbox', agentInboxDir: path.join(tmpDir, 'agent-inbox') }),
    'utf8'
  );
  const { server, agentInbox } = createLocalHubServer({
    dataDir: tmpDir,
    watchAnswers: false,
    localAuthToken: token,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const r = await fetch(`${base}/api/kb/zone?name=${encodeURIComponent('Mournful Cliffside')}`);
    const d = await r.json();
    assert.equal(d.campaignGuide?.name, 'Mournful Cliffside');
    assert.match(d.campaignGuide?.bossTips?.boss || '', /Vorana/i);
    assert.match(d.campaignGuide?.bossTips?.knownBug || '', /75% HP|invulnerab/i);

    // Non-collision check
    const pit = await fetch(`${base}/api/kb/zone?name=Pit`).then((x) => x.json());
    assert.equal(pit.campaignGuide?.name, 'Pit');
    assert.equal(pit.campaignGuide?.bossName, 'Brakkus, the Juggernaut');
    const grotto = await fetch(`${base}/api/kb/zone?name=Grotto`).then((x) => x.json());
    assert.equal(grotto.campaignGuide, null);

    // All 24 poe.ninja categories exposed
    assert.equal(NINJA_CATEGORIES.length, 24);
    const cats = await fetch(`${base}/api/ninja/categories`).then((x) => x.json());
    assert.equal(cats.categories.length, 24);

    // Agent Inbox saves ALL pasted screenshots (not just 1!)
    const setRes = await fetch(`${base}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-poe2-local-token': token },
      body: JSON.stringify({ aiMode: 'agent-inbox', agentInboxDir: path.join(tmpDir, 'agent-inbox') }),
    });
    assert.equal(setRes.status, 200);
    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const askRes = await fetch(`${base}/api/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-poe2-local-token': token },
      body: JSON.stringify({ question: 'Inspect both screenshots', screenshots: [tinyPng, `${tinyPng} `] }),
    });
    const askJson = await askRes.json();
    assert.equal(askJson.queuedToInbox, true);
    const qJson = JSON.parse(fs.readFileSync(path.join(askJson.questionDir, 'question.json'), 'utf8'));
    assert.equal(qJson.screenshotCount, 2);
    assert.equal(qJson.files.screenshots.length, 2);
    assert.ok(fs.existsSync(qJson.files.screenshots[0]));
    assert.ok(fs.existsSync(qJson.files.screenshots[1]));

    // Dictation endpoints require local session token when configured, then return 503 when no OpenAI key saved
    const unauthTok = await fetch(`${base}/api/transcribe/realtime-token`, { method: 'POST' });
    assert.equal(unauthTok.status, 403);
    const authTok = await fetch(`${base}/api/transcribe/realtime-token`, { method: 'POST', headers: { 'x-poe2-local-token': token } });
    assert.equal(authTok.status, 503);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v1.3.5: Full-height Guide CSS, #tab-regex & plain-English Verisium copy verified in Public Edition', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'overlay', 'renderer', 'styles.css'), 'utf8');
  assert.ok(!/\.regex-accordion\s*\{[^}]*max-height:\s*270px/i.test(css));
  assert.ok(!/\.scroll-list\s*\{[^}]*max-height:\s*410px/i.test(css));
  assert.ok(!/\.ninja-list\s*\{[^}]*max-height:\s*410px/i.test(css));
  assert.ok(css.includes('#tab-regex,'));

  const guideJs = fs.readFileSync(path.join(__dirname, '..', 'overlay', 'renderer', 'guide.js'), 'utf8');
  assert.ok(!guideJs.includes('If your league/character also runs'));
  assert.ok(guideJs.includes('Endgame Hub'));
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
require('./helpers/isolated-env');

const { loadConfig, saveConfig, resolveFeatureAi } = require('../hub/config');
const { createLocalHubServer } = require('../hub/server');
const { parsePobXml } = require('../hub/pob-parser');
const { WindowsInputBridge } = require('../overlay/win-input');
const { TradeBrowserManager } = require('../overlay/trade-browser');
const { parseOutgoingTradeActionLine } = require('../overlay/client-log');

const SAMPLE_POB_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="68" targetVersion="0_1" className="Huntress" ascendClassName="Amazon" mainSocketGroup="1">
    <PlayerStat stat="CombinedDPS" value="21000"/>
    <PlayerStat stat="TotalEHP" value="6500"/>
    <PlayerStat stat="Life" value="1600"/>
    <PlayerStat stat="FireResist" value="48"/>
    <PlayerStat stat="ColdResist" value="75"/>
    <PlayerStat stat="LightningResist" value="55"/>
    <PlayerStat stat="ChaosResist" value="0"/>
  </Build>
  <Tree activeSpec="1"><Spec treeVersion="0_1" classId="6" ascendClassId="1" nodes="100,101,102"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" slot="Weapon 1"><Gem nameSpec="Lightning Spear" level="15" enabled="true"/></Skill></SkillSet></Skills>
  <Items activeItemSet="1"><Item id="1">Rarity: RARE\nStorm Pike\nHunting Spear</Item><ItemSet id="1"><Slot name="Weapon 1" itemId="1"/></ItemSet></Items>
</PathOfBuilding2>`;

test('Public per-feature model & effort overrides resolve independently and fall back to defaults', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-v131-cfg-'));
  const settingsPath = path.join(tmpDir, 'settings.json');
  try {
    saveConfig({
      aiMode: 'api',
      aiProvider: 'gemini',
      aiModel: 'gemini-4-hydrogen',
      aiDefaultEffort: 'medium',
      goalTriageMode: 'math',
      aiFeatureOverrides: {
        askAi: { model: '', effort: 'low' },
        goalTriage: { model: 'gemini-4-hydrogen', effort: 'medium' },
        buildCoach: { model: 'gemini-4-neon', effort: 'high' },
      },
    }, settingsPath);

    const cfg = loadConfig(settingsPath);
    assert.equal(cfg.goalTriageMode, 'math');

    const ask = resolveFeatureAi(cfg, 'askAi');
    assert.equal(ask.model, 'gemini-4-hydrogen');
    assert.equal(ask.reasoningEffort, 'low');

    const coach = resolveFeatureAi(cfg, 'buildCoach');
    assert.equal(coach.model, 'gemini-4-neon');
    assert.equal(coach.reasoningEffort, 'high');

    const shopper = resolveFeatureAi(cfg, 'upgradeShopper');
    assert.equal(shopper.model, 'gemini-4-hydrogen');
    assert.equal(shopper.reasoningEffort, 'high');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Public Hub /api/build/goal-triage runs instant $0 math mode cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-v131-hub-'));
  fs.writeFileSync(path.join(tmpDir, 'settings.json'), JSON.stringify({
    agentInboxDir: path.join(tmpDir, 'inbox'),
    agentAnswersDir: path.join(tmpDir, 'answers'),
  }));
  const { server } = createLocalHubServer({
    dataDir: tmpDir,
    watchAnswers: false,
    fetchImpl: async () => ({ ok: false, status: 503, text: async () => '', json: async () => ({}) }),
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const build = parsePobXml(SAMPLE_POB_XML, { characterNameHint: 'PubExile' });

  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/build/goal-triage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        goal: 'dying',
        mode: 'math',
        build,
        pobLab: {
          bossing: { fireRes: 48, coldRes: 75, lightningRes: 55 },
          nextPassives: [{ name: 'Iron Reflexes', pointsNeeded: 1, dpsDeltaPct: 0, ehpDeltaPct: 12.4 }],
        },
      }),
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.mode, 'local-math');
    assert.ok(data.recommendations.length >= 1);
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Public Trade popup auto-close, URL allowlist, and Client.txt trade action parser work cleanly', async () => {
  assert.equal(parseOutgoingTradeActionLine('[INFO Client 1] @To Seller: Hi, I would like to buy your Bow')?.type, 'whisper-sent');
  assert.equal(parseOutgoingTradeActionLine('[INFO Client 1] @To Buddy: hi'), null);
  assert.equal(parseOutgoingTradeActionLine('[INFO Client 1] Connecting to instance server at 1.2.3.4:6112'), null);
  assert.equal(parseOutgoingTradeActionLine('[INFO Client 1] : You have entered Seller\'s Hideout.')?.type, 'hideout-teleport');
  const closed = [];
  const mgr = new TradeBrowserManager({
    winInput: { async getActiveWindowTitle() { return 'PoE2 Trade'; }, async closeBrowserWindowHandle(h) { closed.push(h); return true; }, async focusPoe2() { return true; } },
  });
  assert.equal((await mgr.openTradeUrl('https://evil.example.com/x', { preference: 'in-overlay' })).ok, false);
  // Unverified external popup ownership must NOT close arbitrary browser windows
  mgr.activePopup = { mode: 'external', hwnd: '12345', pid: 4242, ownershipVerified: false, openedAt: Date.now() };
  assert.equal(await mgr.handleTradeActionDetected({ autoClose: true }), false);
  assert.deepEqual(closed, []);
  // Verified external popup ownership closes cleanly with expected handle;pid
  mgr.activePopup = { mode: 'external', hwnd: '12345', pid: 4242, ownershipVerified: true, openedAt: Date.now() };
  assert.equal(await mgr.handleTradeActionDetected({ autoClose: true }), true);
  assert.deepEqual(closed, ['12345;4242']);
});

test('Public native helper reports whether the game is running', {
  skip: process.platform !== 'win32' || !fs.existsSync(path.join(__dirname, '../overlay/win-helper/poe2-win-helper.exe')),
}, async () => {
  const bridge = new WindowsInputBridge();
  try {
    bridge.start();
    assert.equal(bridge.isUsingNativeHelper(), true);
    assert.equal(typeof (await bridge.isPoe2Running()), 'boolean');
  } finally {
    bridge.stop();
  }
});

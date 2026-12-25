const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
require('./helpers/isolated-env');

const {
  formatShopperPlanForCoach,
  formatSimulationResultsForCoach,
  normalizeCoachAppFeedback,
  normalizeRecommendedMainSkills,
} = require('../hub/pob-parser');
const { Pob2Bridge } = require('../overlay/pob-bridge');

const ROOT = path.join(__dirname, '..');

test('Public Build Coach helpers format Shopper plan, PoB2 sim results, skill fixes, and PII-scrubbed local feedback', () => {
  const txt = formatShopperPlanForCoach({
    recommendedOption: 'A',
    shoppingOptions: {
      A: {
        title: 'Main Weapon',
        items: [{ slot: 'Weapon 1', title: 'Spear', liveListings: [{ priceText: '1 divine', name: 'Storm Spear', isInstantBuyout: true }] }],
      },
    },
  });
  assert.match(txt, /AI Recommended: Option A/);
  assert.match(txt, /Instant Buyout/);

  const simTxt = formatSimulationResultsForCoach([
    { ok: true, kind: 'query', queryType: 'gems', query: 'charge', results: [{ name: 'Perpetual Charge', isSupport: true, tier: 2 }] },
  ]);
  assert.match(simTxt, /Perpetual Charge \[Support, T2/);

  const fb = normalizeCoachAppFeedback({ kind: 'bug', area: 'shopper', severity: 'medium', title: 'Bad calc for TestExile', detail: 'TestExile saw 0%' }, null, { characterName: 'TestExile' });
  assert.equal(fb.kind, 'bug');
  assert.ok(!fb.title.includes('TestExile'));

  const rec = normalizeRecommendedMainSkills(['Spark'], { skills: [{ socketGroupIndex: 1, enabled: true, activeSkill: { name: 'Spark' } }] }, []);
  assert.deepEqual(rec, { skillNames: ['Spark'], socketGroupIndices: [1] });
});

test('Public Build Coach archives chat history locally and has zero silent phone-home on appFeedback', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-coach-'));
  try {
    const bridge = new Pob2Bridge({ userDataDir: tmpDir });
    const msgs = Array.from({ length: 28 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `Turn ${i}`, at: `2026-12-14T00:00:${String(i).padStart(2, '0')}Z` }));
    const saved = bridge.saveCharacterMemory('PubExile', { chatMessages: msgs });
    assert.equal(saved.chatMessages.length, 24);
    assert.equal(saved.chatArchive.length, 4);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const srv = fs.readFileSync(path.join(ROOT, 'hub', 'server.js'), 'utf8');
  assert.match(srv, /app\.post\('\/api\/build\/chat',\s*requireLocalTokenIfSet,/);
  assert.match(srv, /formatShopperPlanForCoach/);
  assert.match(srv, /normalizeCoachAppFeedback/);
  assert.match(srv, /normalizeRecommendedMainSkills/);
  assert.match(srv, /parseStructuredCoachJson/);
  assert.match(srv, /edition: 'public'/);
  assert.ok(!srv.includes('build-coach-audit'), 'Public server must NEVER phone home or file remote Squad ideas');

  const ba = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'build-advisor.js'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(ba, /window\.POE2_OPEN_FEEDBACK_REVIEW\(fb\)/, 'Coach feedback only opens the review window, where the player decides');
  assert.ok(!ba.includes('/issues/new'), 'Build Advisor must not build a GitHub issue link that skips the review window');
  assert.match(ba, /executeCoachTurn/);
  assert.match(ba, /getEnabledSkillGroups\(bState\.build\)/);
  assert.ok(!ba.includes('getSelectableMainSkills'), 'Must NOT call undefined getSelectableMainSkills');
  assert.match(ba, /api\.pobEngineQuery/);
  const gateIdx = ba.indexOf('function updateMainSkillGate()');
  const gateBlock = ba.slice(gateIdx, gateIdx + 950);
  assert.ok(!gateBlock.includes('#build-ask-send-btn'), 'Build Coach must stay unblocked even with 0 main skills checked');

  const appJs = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'app.js'), 'utf8');
  assert.match(appJs, /ask-coach-fix-skills-btn/);
  assert.match(appJs, /ask-coach-gh-issue-btn/);
  assert.match(appJs, /clearActiveChat\?\./);
});

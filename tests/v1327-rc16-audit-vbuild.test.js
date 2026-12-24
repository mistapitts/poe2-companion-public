'use strict';

// The Build tab, seen from the player: what one plan, one character or one skill was calculated for stays with it.

const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/isolated-env');

const { openHero, pobXml } = require('./helpers/renderer-page');
const { analyzeBuild, diffCurrentVsTargetBuild, parsePobXml, summarizeBuildForAi } = require('../hub/pob-parser');

const listing = (name) => ({ id: name, itemName: name, priceText: '5 exalted', isInstantBuyout: true, tradeUrl: 'https://www.pathofexile.com/trade2', explicitMods: ['+50 to maximum Life'], rawItemText: `Rarity: RARE\n${name}\nIron Crown` });
const crowns = (name, count, more = {}) => ({ ok: true, plan: { summary: 'A plan', recommendedOption: 'A', shoppingOptions: { A: { title: 'Crowns', items: [{ slot: 'Helmet', title: 'Crown', liveListings: Array.from({ length: count }, (_, i) => listing(`${name} ${i + 1}`)), ...more }] } } } });
const openNextListings = async (page) => {
  const [list] = page.all('.more-listings-details');
  list.open = true;
  list.dispatch('toggle');
  await page.idle();
};

const lateChecks = {
  'opened "Next Listings"': async (page) => {
    await page.click('build-generate-btn');
    return () => openNextListings(page);
  },
  'loaded more listings': async (page) => {
    await page.click('build-generate-btn');
    await openNextListings(page);
    const loading = page.hold('POST /api/trade/fetch-more');
    await page.click('.build-load-more-listings-btn');
    return () => loading[0].answer({ ok: true, listings: [listing('Red 5')] });
  },
};
for (const [what, prepare] of Object.entries(lateChecks)) {
  test(`RC16 a new Shopper plan does not show the calculation of an old listing after the player ${what} while it was being made`, async (t) => {
    const page = await openHero(t, { subTab: 'shopper', answers: { 'POST /api/build/advise': crowns('Red', 4, { extraListingIds: ['5'], liveQueryId: 'q' }), 'pob:engine-simulate-item': { ok: true, dpsDeltaPct: 11, ehpDeltaPct: 1 } } });
    const startCheck = await prepare(page);
    page.answer('POST /api/build/advise', crowns('Blue', 5));
    const asking = page.hold('POST /api/build/advise');
    await page.click('build-generate-btn');
    const checks = page.hold('pob:engine-simulate-item');
    await startCheck();
    assert.equal(checks.length, 1);
    assert.match(JSON.stringify(checks[0].body), /Red/);
    checks.stop();
    await asking[0].go();
    await checks[0].answer({ ok: true, dpsDeltaPct: 99, ehpDeltaPct: 9 });

    const shown = page.el('build-recs-main').innerHTML;
    assert.match(shown, /Blue 5/);
    assert.doesNotMatch(shown, /99%/);
    const asked = page.sent('pob:engine-simulate-item').map((body) => JSON.stringify(body));
    assert.equal(asked.filter((body) => body.includes('Blue')).length, 3, 'The listings of the new plan are tested');
    assert.match(asked.at(-1), /Blue/, 'Nothing of the old plan is tested any more');
  });
}

test('RC16 a search in the chat history shows what follows the words it found, also when a common word stands before them', async (t) => {
  const text = `${'Maps are about speed. '.repeat(30)}Take the Cloak of Flame and drop Mind Over Matter before the Arbiter. ${'More about maps. '.repeat(30)}`;
  const ending = `${'Maps are about speed. '.repeat(30)}Take the Cloak of Flame.`;
  for (const [message, query, wanted] of [
    [text, 'What about the Cloak of Flame?', /Take the Cloak of Flame and drop Mind Over Matter before the Arbiter/],
    [text, 'cloak maps', /Take the Cloak of Flame and drop Mind Over Matter before the Arbiter/],
    [ending, 'cloak maps', /Take the Cloak of Flame\.$/],
  ]) {
    let asked = 0;
    const page = await openHero(t, {
      subTab: 'coach',
      beforeOpen: (app) => app.pobBridge.saveCharacterMemory('Hero', { playstyle: { primarySkills: ['Spark'] }, chatArchive: [{ role: 'assistant', text: message, at: '2026-01-01T00:00:00.000Z' }] }),
      answers: { 'POST /api/build/chat': () => { asked += 1; return { ok: true, edition: 'public', answer: 'Yes.', simRequests: asked === 1 ? [{ kind: 'history', query, label: 'Earlier' }] : [] }; } },
    });
    await page.type('build-ask-input', 'What did you say?');
    await page.click('build-ask-send-btn');
    const [{ matches }] = page.sent('POST /api/build/chat').at(-1).simulationResults;
    assert.match(matches[0].text, wanted, query);
    assert.ok(matches[0].text.length <= 320);
    page.close();
  }
});

test('RC16 listings that the purchase type filter brings to the top are tested too', async (t) => {
  const plan = crowns('Red', 8);
  plan.plan.shoppingOptions.A.items[0].liveListings.forEach((l, i) => { l.isInstantBuyout = i % 2 === 0; });
  const page = await openHero(t, { subTab: 'shopper', answers: { 'POST /api/build/advise': plan, 'pob:engine-simulate-item': { ok: true, dpsDeltaPct: 11, ehpDeltaPct: 1 } } });
  await page.click('build-generate-btn');
  await page.choose('build-trade-mode-select', 'instant');
  const shown = () => page.all('.listing-sim-slot').slice(0, 3).map((slot) => [slot.dataset.simBadgeId, /\+11% DPS/.test(slot.textContent)]);
  assert.deepEqual(shown(), [['A_0_0', true], ['A_0_2', true], ['A_0_4', true]]);
  assert.equal(page.sent('pob:engine-simulate-item').length, 4, 'What is tested already is not tested again');

  const asking = page.hold('POST /api/build/advise');
  await page.click('build-generate-btn');
  await page.choose('build-trade-mode-select', 'whisper');
  assert.equal(page.sent('pob:engine-simulate-item').length, 4, 'The plan being made comes first');
  await asking[0].go();
});

test('RC16 two build codes of one answer never have the same name', async (t) => {
  let asked = 0;
  const page = await openHero(t, {
    subTab: 'coach',
    answers: {
      'POST /api/build/chat': () => { asked += 1; return { ok: true, edition: 'public', answer: 'Yes.', simRequests: asked === 1 ? ['Arc', 'Comet'].map((addSupportName) => ({ kind: 'whatif', addSupportName, exportCode: true, label: 'New support' })) : [] }; },
      'pob:engine-simulate-whatif': (body) => ({ ok: true, dpsDeltaPct: 12, ehpDeltaPct: 0, pobShareCode: `code-${body.addSupportName}` }),
    },
  });
  await page.type('build-ask-input', 'Which support?');
  await page.click('build-ask-send-btn');
  assert.deepEqual(page.all('.coach-copy-pob-btn').map((btn) => [btn.textContent.split(': ')[1], btn.dataset.code]), [['New support', 'code-Arc'], ['New support (2)', 'code-Comet']]);
});

test('RC16 no crafting is advised for an item that can no longer be changed', async (t) => {
  for (const mark of ['Sanctified', 'Mirrored', 'Twice Corrupted']) {
    const text = ['Item Class: Boots', 'Rarity: Rare', 'Storm Pace', 'Rawhide Boots', '--------', 'Item Level: 70', '--------', '30% increased Movement Speed', '+80 to maximum Life', '--------', mark].join('\n');
    const page = await openHero(t, { subTab: 'shopper', answers: { 'pob:engine-simulate-whatif': { ok: false, error: 'PoB2 is not available' } } });
    await page.click('build-quick-slot-toggle-btn');
    await page.choose('build-quick-slot-select', 'Boots');
    await page.type('build-quick-slot-text', text);
    await page.click('build-quick-slot-apply-btn');
    const noted = page.app.pobBridge.loadSavedBuild('Hero');
    page.close();
    const imported = parsePobXml(pobXml({ name: 'Hero' }).replace('+50 to maximum Life', `+50 to maximum Life\n${mark}`));
    for (const [build, slot] of [[noted, 'Boots'], [imported, 'Helmet']]) {
      assert.equal(build.equipped[slot].openSlots, 0, `${mark} ${slot}`);
      assert.deepEqual(analyzeBuild(build).easyCrafts.filter((craft) => craft.slot === slot), [], `${mark} ${slot}`);
      assert.match(summarizeBuildForAi(build), new RegExp(`\\[${slot}\\].*${mark.split(' ').at(-1)}`));
    }
  }
});

test('RC16 the target comparison does not call a support missing that is in the turned-off skill of the player', () => {
  const build = (enabled, supports) => parsePobXml(pobXml({ name: 'Hero' }).replace(
    /<Skill enabled="true"([^>]*)>(<Gem nameSpec="Spark"[^>]*>)/,
    `<Skill enabled="${enabled}"$1>$2${supports.map((name) => `<Gem nameSpec="${name}" skillId="Support${name.replace(/ /g, '')}" level="1" quality="0" enabled="true"/>`).join('')}`,
  ));
  const target = build(true, ['Lightning Penetration', 'Controlled Destruction']);
  assert.match(diffCurrentVsTargetBuild(build(false, ['Lightning Penetration', 'Controlled Destruction']), target), /Spark — TURNED OFF in the current build$/m);
  assert.match(diffCurrentVsTargetBuild(build(false, ['Lightning Penetration']), target), /Spark — TURNED OFF in the current build; missing supports: Controlled Destruction$/m);
});

test('RC16 Quick Goal Help marks its answer when the Shopper has a newer plan than the one it is about', async (t) => {
  const planNamed = (name) => { const answer = crowns(name, 1); answer.plan.shoppingOptions.A.title = `${name} crowns`; return answer; };
  const page = await openHero(t, { subTab: 'shopper', answers: { 'POST /api/build/advise': planNamed('Red'), 'pob:engine-simulate-item': { ok: true, dpsDeltaPct: 11, ehpDeltaPct: 1 } } });
  const makePlan = async (name) => {
    page.answer('POST /api/build/advise', planNamed(name));
    await page.click('.build-subtab-btn[data-bsub="shopper"]');
    await page.click('build-generate-btn');
    await page.click('.build-subtab-btn[data-bsub="lab"]');
  };
  const askForBosses = () => page.click(page.all('.build-goal-quick-btn').find((btn) => btn.dataset.goal === 'bosses'));
  await makePlan('Red');
  await askForBosses();
  assert.match(page.text('build-goal-result'), /Red crowns/);
  assert.doesNotMatch(page.text('build-goal-result'), /Outdated/);
  await makePlan('Blue');
  assert.match(page.text('build-goal-result'), /Outdated: made before your newest Shopper plan.*Red crowns/);

  const asking = page.hold('POST /api/build/goal-triage');
  await askForBosses();
  await makePlan('Green');
  await asking[0].go();
  assert.match(page.text('build-goal-result'), /Outdated.*Blue crowns/, 'An answer that comes after the new plan');
  asking.stop();
  await askForBosses();
  assert.match(page.text('build-goal-result'), /Green crowns/);
  assert.doesNotMatch(page.text('build-goal-result'), /Outdated/);
  await page.click('build-goal-close-btn');
  await makePlan('White');
  assert.equal(page.text('build-goal-result'), '', 'A closed answer stays closed');
});

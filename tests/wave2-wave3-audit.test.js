const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
require('./helpers/isolated-env');
const { parsePobXml, parseBudgetToTradeCap, formatShopperPlanForCoach } = require('../hub/pob-parser');
const { Poe2TradeClient } = require('../hub/trade');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const KB = JSON.parse(fs.readFileSync(path.join(ROOT, 'kb', 'campaign_zones.json'), 'utf8'));

function loadGuideApi() {
  const win = { URL };
  win.window = win;
  const ctx = vm.createContext(win);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'guide.js'), 'utf8'), ctx);
  return ctx.POE2_GUIDE;
}

test('Wave 3 P0-1: Act 6 Companion Dreams resolve cleanly across ALL 6 visit orders without looping back to Tavakai', () => {
  const G = loadGuideApi();
  const expanse = KB.zones.find((z) => z.name === 'Corrupted Expanse');
  const dreams = ["Asala's Dream", "Doryani's Dream", "Tavakai's Dream"];
  const perms = [
    [0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0],
  ];

  for (const p of perms) {
    // After visiting first dream (even if it's Tavakai!), returning to Corrupted Expanse MUST route to an UNVISITED dream!
    const visited1 = ['All That Remains', 'Corrupted Expanse', dreams[p[0]]];
    const v1 = G.resolveSmartZoneView({
      guide: expanse,
      allZones: KB.zones,
      charProgress: { visitedZones: visited1, questProgressOrder: 56 },
    });
    assert.ok(v1.activeCampaignStep, 'Expected active step after 1st dream');
    assert.notEqual(v1.activeCampaignStep.name, dreams[p[0]], `Must not loop back to already-visited ${dreams[p[0]]}`);

    // After visiting ALL 3 dreams in any order, returning to Corrupted Expanse MUST advance to Oriana's Dream!
    const visitedAll3 = ['All That Remains', 'Corrupted Expanse', dreams[p[0]], dreams[p[1]], dreams[p[2]]];
    const vAll = G.resolveSmartZoneView({
      guide: expanse,
      allZones: KB.zones,
      charProgress: { visitedZones: visitedAll3, questProgressOrder: 56 },
    });
    assert.equal(vAll.activeCampaignStep?.name, "Oriana's Dream", `All 3 dreams visited (${p.join(',')}) must advance to Oriana's Dream`);
  }
});

test('Wave 3 P0-3 & P1-5 & P2-2: No fake Grand Arena->Pantheon shortcut, Mud Burrow has no waypoint, Endgame backtrack shows local zone', () => {
  const G = loadGuideApi();
  const route = G.findZoneRoute({
    fromZone: 'The Grand Arena',
    toZone: 'Eternal Pantheon',
    allZones: KB.zones,
    visitedZones: [],
  });
  assert.ok(route && route.path.includes('Plaza of Patrons'), `Grand Arena -> Eternal Pantheon must pass through Plaza of Patrons, got: ${route?.path?.join(' -> ')}`);

  const mudRoute = G.findZoneRoute({
    fromZone: 'Clearfell Encampment',
    toZone: 'Mud Burrow',
    allZones: KB.zones,
    visitedZones: ['Clearfell Encampment', 'Clearfell', 'Mud Burrow'],
  });
  assert.ok(mudRoute && mudRoute.waypointShortcut !== 'Mud Burrow', 'Mud Burrow has no waypoint — must not suggest warping to Mud Burrow');

  const deshar = KB.zones.find((z) => z.name === 'Deshar');
  const backtrack = G.resolveSmartZoneView({
    guide: deshar,
    allZones: KB.zones,
    charProgress: { visitedZones: ['Deshar', 'Nexus of Nightmare'], questProgressOrder: 59 },
  });
  assert.equal(backtrack.isRevisitingEarlier, false, 'Endgame character backtracking to Deshar should see local zone/buff/Runestone tips, not 22-hop route to Nexus');
});

test('Wave 3 P0-4, P1-4, P1-6, P1-8, P1-9: Verified 1.0 KB facts (Citadels, Act 5 Rafe/Anatolia, Gemrot, levels, Conquerors Castle attacks, Atlas maps)', () => {
  const byName = (n) => KB.zones.find((z) => z.name === n);
  const iron = byName('The Iron Citadel');
  const stone = byName('The Stone Citadel');
  assert.match(iron.requiredObjective, /Ancient Crisis Fragment/i);
  assert.doesNotMatch(iron.requiredObjective, /Weathered Crisis Fragment/i);
  assert.match(stone.requiredObjective, /Weathered Crisis Fragment/i);
  assert.doesNotMatch(stone.requiredObjective, /Ancient Crisis Fragment/i);

  assert.equal(byName('The Undercroft').bossName, null, 'Rafe in Undercroft is a friendly NPC, not a boss');
  assert.equal(byName('Gardens of Cecilia').bossName, 'Anatolia, the Dawn Artist');
  assert.equal(byName('Tomb of the Consort').areaLevel, 8);
  assert.equal(byName('Lightless Passage').areaLevel, 22);
  assert.equal(byName('Mystic Refuge').areaLevel, 35);
  assert.doesNotMatch(JSON.stringify(byName('The Azak Bog')), /Gembloom Skull/i);
  assert.ok(!(byName('The Drowned City').rewards || []).some((r) => r.id === 'a3_molten_reforge'));

  assert.equal(byName('Sacred Reservoir').bossName, 'Zahmir, the Blade Sovereign');
  assert.equal(byName('Razed Fields').bossName, 'Elvara and Rael');
  for (const castle of ['Morukoa Castle', 'Lazarin Castle', 'Rathmire Castle', 'The Sanguar Sanctuary']) {
    assert.ok(byName(castle)?.bossTips?.attacks?.length >= 2, `${castle} must have structured boss attacks`);
  }
  for (const m of ['Academy', 'Amphitheatre', 'Archives', 'Chasm', 'Docks', 'Mesa']) {
    assert.ok(byName(m), `Missing 1.0 Atlas map: ${m}`);
  }
});

test('Wave 2 POBB-03, SHOP-03, COACH-02, SHOP-01: Tree jewels parsed, Chaos/Mirror budget converted, Coach reads real Shopper fields, Trade paces X-Rate-Limit', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
  <PathOfBuilding2>
    <Build level="70" className="Huntress" ascendClassName="Amazon" mainSocketGroup="1"/>
    <Tree activeSpec="1"><Spec nodes="100,200"><Sockets><Socket nodeId="200" itemId="5"/></Sockets></Spec></Tree>
    <Items activeItemSet="1">
      <Item id="5">Rarity: RARE\nDoom Shard\nSapphire\n+12% increased Lightning Damage\n</Item>
      <ItemSet id="1"></ItemSet>
    </Items>
    <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" slot="Weapon 1"><Gem nameSpec="Lightning Spear" level="18" enabled="true"/></Skill></SkillSet></Skills>
  </PathOfBuilding2>`;
  const parsed = parsePobXml(xml);
  assert.equal(parsed.jewels.length, 1, 'Allocated tree socket jewel must populate build.jewels');
  assert.equal(parsed.jewels[0].name, 'Doom Shard');

  const chaosCap = parseBudgetToTradeCap('100 chaos', 120, { chaos: 2.5 });
  assert.equal(chaosCap.currency, 'exalted');
  assert.equal(chaosCap.maxExalted, 250);
  const mirCap = parseBudgetToTradeCap('1 mirror', 120, { mirror: 54000 });
  assert.equal(mirCap.currency, 'divine');
  assert.equal(mirCap.maxAmount, 450);
  // Without a verified rate for the currency itself, the budget stays in that currency.
  const unratedChaos = parseBudgetToTradeCap('100 chaos', 120);
  assert.deepEqual([unratedChaos.currency, unratedChaos.maxAmount, unratedChaos.maxExalted], ['chaos', 100, null]);
  const unratedMirror = parseBudgetToTradeCap('1 mirror', 120);
  assert.deepEqual([unratedMirror.currency, unratedMirror.maxAmount, unratedMirror.maxExalted], ['mirror', 1, null]);

  const coachTxt = formatShopperPlanForCoach({
    recommendedOption: 'B',
    budgetCap: { label: '50 ex' },
    focusTick: 2,
    tradeBuyoutFilter: 'instant',
    staleAfterBuildUpdate: true,
    shoppingOptions: {
      B: {
        title: 'Boots + Ring',
        totalEstimatedCost: '42 ex',
        items: [{ slot: 'Boots', title: '30% MS Boots', targetStats: ['30% Movement Speed', '+70 Life'], estimatedCost: '20 ex' }],
      },
    },
  });
  assert.match(coachTxt, /42 ex/);
  assert.match(coachTxt, /30% Movement Speed/);
  assert.match(coachTxt, /REFERENCE ONLY/);

  const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-trade-w2-'));
  try {
    const tc = new Poe2TradeClient(tmpCache);
    const hdrs = new Headers({
      'x-rate-limit-ip': '5:10:60',
      'x-rate-limit-ip-state': '4:10:0',
    });
    tc._updateRateLimitsFromHeaders(hdrs);
    assert.ok(tc.pacingUntil > Date.now(), 'Near-limit X-Rate-Limit-Ip-State must set proactive pacingUntil');
  } finally {
    fs.rmSync(tmpCache, { recursive: true, force: true });
  }
});

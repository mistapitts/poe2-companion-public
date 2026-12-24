const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { getEventListeners } = require('node:events');
require('./helpers/isolated-env');

const {
  buildTradeSearchUrl,
  buildUpgradeTradeQuery,
  extractPobConfigResistancePenalty,
  extractPobQuestRewards,
  normalizeCoachAppFeedback,
  normalizeShoppingItemPrice,
  parseBudgetToTradeCap,
  parsePobXml,
} = require('../hub/pob-parser');
const { Poe2TradeClient, scoreWhisperPriceFixRisk, toExaltedEquivalent } = require('../hub/trade');
const { CurrencyRatesClient } = require('../hub/currency');
const { parsePoe2Item } = require('../hub/item-parser');
const { debiasAndPriceComparables } = require('../hub/rare-auto-pricer');

const laneALeague = 'Conquerors of Wraeclast';

function laneATempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-rc14-lane-a-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// ---------------------------------------------------------------- PoB2 XML

const laneARing = [
  'Rarity: RARE', 'Storm Ward', 'Sapphire Ring', 'Item Level: 80', 'Implicits: 0',
  '+80 to maximum Life', '+40% to Fire Resistance',
].join('\n');

function laneABuildXml({ buildAttrs = '', buildExtra = '', notes = '', ring = laneARing } = {}) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
<Build level="85" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="1" ${buildAttrs}>
<PlayerStat stat="Life" value="1500"/><PlayerStat stat='FireResist' value='75'/>${buildExtra}
</Build>
<Notes>${notes}</Notes>
<Tree activeSpec="1"><Spec treeVersion="0_4" nodes="11,22,33"></Spec></Tree>
<Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" mainActiveSkill="1" slot="Weapon 1">
<Gem nameSpec="Spark" skillId="SparkPlayer" level="20" quality="20" enabled="true"/>
<Gem nameSpec="Lightning Penetration" skillId="SupportLightningPenetrationPlayer" level="1" enabled="true"/>
</Skill></SkillSet></Skills>
<Items activeItemSet="1"><Item id="1">${ring}
<ModRange id="1" range="0.5"/></Item>
<ItemSet id="1"><Slot name="Ring 1" itemId="1"/></ItemSet></Items>
<Config activeConfigSet="1"><ConfigSet id="1"><Input name="resistancePenalty" number="-30"/>
<Input boolean="false" name="questAct 1Ogham ManorCandlemass"/></ConfigSet></Config>
</PathOfBuilding2>`;
}

function laneAImport(xml, message) {
  const build = parsePobXml(xml);
  assert.ok(build, `must import: ${message}`);
  const { rawXml, importedAt, ...facts } = build;
  return facts;
}

test('RC14 a PoB2 item stored as CDATA keeps its name, base type and modifiers', () => {
  const plain = laneAImport(laneABuildXml(), 'plain');
  const ring = plain.equipped['Ring 1'];
  assert.deepEqual([ring.name, ring.baseType, ring.mods], ['Storm Ward', 'Sapphire Ring', ['+80 to maximum Life', '+40% to Fire Resistance']]);
  assert.deepEqual(laneAImport(laneABuildXml({ ring: `<![CDATA[${laneARing}]]>` }), 'CDATA'), plain);

  // Text that contains "]]>" can only be written as two sections.
  const split = laneABuildXml({ ring: `<![CDATA[${laneARing}]]]]><![CDATA[> kept]]>` });
  assert.deepEqual(laneAImport(split, 'split CDATA').equipped['Ring 1'].mods, ['+80 to maximum Life', '+40% to Fire Resistance]]> kept']);

  // Escaped text is decoded once, and a tag inside the item text ends the line before it.
  const encoded = laneARing.replace('Storm Ward', 'Storm&apos;s &#34;Ward&#x22; &amp;lt;&gt;');
  const mixed = laneAImport(laneABuildXml({ ring: `${encoded}<ModRange id="2" range="1"/>Corrupted` }), 'escaped text').equipped['Ring 1'];
  assert.deepEqual([mixed.name, mixed.mods, mixed.corrupted], ['Storm\'s "Ward" &lt;>', ring.mods, true]);
});

test('RC14 text that only looks like PoB2 markup never hides or changes build data', () => {
  const plain = laneAImport(laneABuildXml(), 'plain');
  assert.deepEqual(
    [plain.stats.life, plain.mainSkillName, plain.passiveNodes, plain.configResistancePenalty, plain.pobQuestBuffs.missingIds.includes('a1_candlemass_life')],
    [1500, 'Spark', ['11', '22', '33'], -30, true]
  );
  const fake = '<Build level="1" characterName="Wrong"/><PlayerStat stat="Life" value="99999"/>'
    + '<Skills><SkillSet id="1"><Skill enabled="true"><Gem nameSpec="Fake"/></Skill></SkillSet></Skills>'
    + '<Config><ConfigSet id="1"><Input name="resistancePenalty" number="0"/></ConfigSet></Config>';
  const variants = {
    'an opening comment mark in a CDATA note': { notes: '<![CDATA[todo <!-- check gear ]]>' },
    'a closing comment mark in a CDATA note': { notes: `<![CDATA[done --> ${fake}]]>` },
    'tags in a CDATA note': { notes: `<![CDATA[${fake}]]>` },
    'escaped tags in a note': { notes: fake.replace(/</g, '&lt;').replace(/>/g, '&gt;') },
    'tags in a comment': { buildExtra: `<!-- ${fake} -->` },
    'a CDATA mark in a comment': { buildExtra: '<!-- <![CDATA[ -->' },
    'tags in a comment that starts with ">"': { buildExtra: `<!-->${fake}-->` },
    'comment marks in attributes': { buildAttrs: 'viewMode="<!--" bandit="-->"' },
    'an opening comment mark in an attribute': { buildAttrs: 'viewMode="<!--"' },
    'a tag in a single-quoted attribute': { buildAttrs: 'viewMode=\'<PlayerStat stat="Life" value="99999"/>\'' },
  };
  for (const [what, parts] of Object.entries(variants)) {
    const xml = laneABuildXml(parts);
    assert.deepEqual(laneAImport(xml, what), plain, what);
    assert.equal(extractPobConfigResistancePenalty(xml), -30, what);
    assert.deepEqual(extractPobQuestRewards(xml, 85), plain.pobQuestBuffs, what);
  }
});

test('RC14 an item with variants only has the modifiers of the chosen ones, as in PoB2', () => {
  const item = (lines) => {
    const { baseType, implicits, runes, mods } = laneAImport(laneABuildXml({ ring: ['Rarity: UNIQUE', 'Fixture Regalia', 'Sacrificial Regalia', ...lines].join('\n') }), lines[0]).equipped['Ring 1'];
    return { baseType, implicits, runes, mods };
  };
  assert.deepEqual(item([
    'Unreleased: true', 'Variant: Armour', 'Variant: Evasion', 'Variant: Energy Shield', 'Selected Variant: 3', '{variant:1,2}Pathfinder Coat', '{variant:3}Sacrificial Regalia',
    'Has Alt Variant: true', 'Selected Alt Variant: 1', 'Allow Duplicate Variants: true', 'Sockets: S', 'Rune: Iron Rune', 'LevelReq: 65', 'Requires Class Witch',
    'Implicits: 3', '{enchant}{rune}16% increased Armour', '{variant:2}{tags:life}+10 to maximum Life', '{variant:3}+20 to maximum Life',
    '{variant:1}+30 to Armour', '{variant:2}+30 to Evasion Rating', '{variant:2,3}+30 to maximum Energy Shield', '{variant:1}{disabled}+5 to Strength', '+40% to Fire Resistance',
  ]), {
    baseType: 'Sacrificial Regalia', runes: ['16% increased Armour'], implicits: ['+20 to maximum Life'],
    mods: ['+20 to maximum Life', '+30 to Armour', '+30 to maximum Energy Shield', '+40% to Fire Resistance'],
  });
  // Versions and variants are chosen independently, or one variant is chosen for each group.
  assert.deepEqual(item([
    'Version: Old', 'Version: Current', 'Selected Version: 2', 'Variant: Life', 'Variant: Mana', 'Selected Variant: 1', 'Implicits: 0',
    '{variant:1}{version:1}+10 to maximum Life', '{variant:1}{version:2}+20 to maximum Life', '{variant:2}{version:2}+20 to maximum Mana', '{version:1}+1 to Strength', '{version:2}+2 to Strength',
  ]).mods, ['+20 to maximum Life', '+2 to Strength']);
  assert.deepEqual(item([
    'Variant: None', 'Variant: Life', 'Variant: Mana', 'Selected Variant Group: 1=2', 'Selected Variant Group: 2=1', 'Implicits: 0',
    '{variant:1}{group:1,2}', '{variant:2}{group:1}+20 to maximum Life', '{variant:3}{group:1}+20 to maximum Mana', '{variant:2}{group:2}+5 to Dexterity', '+40% to Fire Resistance',
  ]).mods, ['+20 to maximum Life', '+40% to Fire Resistance']);
  assert.deepEqual(item(['Implicits: 0', '{variant:1}+20 to maximum Life', '{variant:2}+20 to maximum Mana']).mods, ['+20 to maximum Life', '+20 to maximum Mana'], 'nothing says which one is chosen');
});

test('RC14 only the active tree, skills, items and settings of a PoB2 build are read', () => {
  const build = parsePobXml(`<PathOfBuilding2><Build level="85" className="Sorceress" mainSocketGroup="1"/>
<Tree activeSpec="2"><Spec treeVersion="0_3" nodes="1,2"/><Spec treeVersion="0_4" nodes="33,44"><Sockets>
<Socket nodeId="33" itemId="2"/><Socket nodeId="44" itemId="0"/></Sockets></Spec></Tree>
<Skills activeSkillSet="2"><SkillSet id="1"><Skill enabled="true"><Gem nameSpec="Old" skillId="OldPlayer"/></Skill></SkillSet>
<SkillSet id="2"><Skill enabled="true" removed="true"><Gem nameSpec="Deleted" skillId="DeletedPlayer"/></Skill>
<Skill enabled="true"><Gem nameSpec="Spark" skillId="SparkPlayer"/></Skill></SkillSet></Skills>
<Items activeItemSet="2"><Item id="1">${laneARing}</Item><Item id="2">Rarity: RARE\nGlyph Eye\nRuby\n+5% to Fire Resistance</Item>
<ItemSet id="1"><Slot name="Ring 1" itemId="1"/></ItemSet>
<ItemSet id="2"><Slot name="Ring 2" itemId="1"/><Slot name="Jewel 33" itemId="2"/></ItemSet></Items>
<Config activeConfigSet="2"><ConfigSet id="1"><Input name="resistancePenalty" number="0"/></ConfigSet>
<ConfigSet id="2"><Input name="resistancePenalty" number="-10"/></ConfigSet></Config></PathOfBuilding2>`);
  assert.deepEqual([build.treeVersion, build.passiveNodes, build.emptyJewelSockets], ['0_4', ['33', '44'], ['44']]);
  assert.deepEqual([build.mainSkillName, build.skills.map((group) => group.activeSkill.name)], ['Spark', ['Spark']]);
  assert.deepEqual([Object.keys(build.equipped), build.jewels.map((jewel) => jewel.name)], [['Ring 2'], ['Glyph Eye']]);
  assert.equal(build.configResistancePenalty, -10);
});

test('RC14 a damaged PoB2 document or one with sign-in data is refused', () => {
  const good = laneABuildXml();
  for (const [what, xml] of Object.entries({
    'a missing closing tag': good.replace('</Items>', ''),
    'a cut-off end': good.slice(0, -20),
    'no end at all': good.replace('</PathOfBuilding2>', ''),
    'crossing tags': good.replace('</SkillSet></Skills>', '</Skills></SkillSet>'),
    'a second root': `${good}<PathOfBuilding2><Build level="1"/></PathOfBuilding2>`,
    'text after the root': `${good} trailing`,
    'an unfinished comment': good.replace('<Notes>', '<!-- <Notes>'),
    'an unfinished CDATA section': good.replace('<Notes>', '<Notes><![CDATA['),
    'a repeated attribute': good.replace('level="85"', 'level="85" level="1"'),
    'an unquoted attribute': good.replace('level="85"', 'level=85'),
    'a document type': good.replace('<PathOfBuilding2>', '<!DOCTYPE a [<!ENTITY b "c">]><PathOfBuilding2>'),
    'an account list': good.replace('<Notes>', '<Accounts><Account name="x"/></Accounts><Notes>'),
    'a sign-in token': good.replace('<Notes>', '<Misc accessToken="x"/><Notes>'),
  })) {
    assert.notEqual(xml, good, what);
    assert.equal(parsePobXml(xml), null, what);
  }
});

test('RC14 the character name inside a PoB2 code is read from its real Build tag only', () => {
  const nameIn = (parts) => parsePobXml(laneABuildXml(parts)).explicitXmlCharacterName;
  assert.equal(nameIn({ buildAttrs: 'characterName=" Zo&#235;&amp;Co "' }), 'Zoë&Co');
  assert.equal(nameIn({ buildAttrs: "characterName='Stormcaller'" }), 'Stormcaller');
  assert.equal(nameIn({}), '');
  assert.equal(nameIn({ notes: '<![CDATA[<Build characterName="Wrong"/>]]>' }), '');
  assert.equal(nameIn({ buildExtra: '<!-- <Build characterName="Wrong"/> -->' }), '');
  for (const input of [undefined, null, '', 'not xml', '<PathOfBuilding><Build characterName="Other game"/></PathOfBuilding>', '<PathOfBuilding2><Build characterName="Cut off"']) {
    assert.equal(parsePobXml(input), null, String(input));
  }
  const build = parsePobXml(laneABuildXml({ buildAttrs: 'characterName="Stormcaller"' }), { overrideCharacterName: 'Someone Else' });
  assert.deepEqual([build.characterName, build.explicitXmlCharacterName], ['Someone Else', 'Stormcaller']);
});

test('RC14 hostile PoB2 markup is refused or read in linear time', () => {
  const limit = 2 * 1024 * 1024;
  const wrap = (body) => `<PathOfBuilding2><Build level="1"/>${body}</PathOfBuilding2>`;
  const fill = (unit) => unit.repeat(Math.floor((limit - 200) / unit.length));
  const started = performance.now();
  assert.equal(parsePobXml(wrap(fill('<!--'))), null);
  assert.equal(parsePobXml(wrap(fill('<![CDATA['))), null);
  assert.equal(parsePobXml(`<PathOfBuilding2><Build${fill(' ')}!/></PathOfBuilding2>`), null);
  assert.equal(parsePobXml(`<PathOfBuilding2><Build name="${fill('x')}`), null);
  assert.ok(parsePobXml(wrap('<a>'.repeat(limit / 8) + '</a>'.repeat(limit / 8))));
  assert.ok(parsePobXml(wrap(`<Notes>${fill('&amp;')}</Notes>`)));
  assert.ok(parsePobXml(wrap(`<Items><Item id="1">${fill('a\n')}</Item></Items>`)));
  assert.ok(parsePobXml(wrap(`<Items><Item id="1">Rarity: RARE\nCrown\n${fill('{')}</Item></Items>`)));
  assert.equal(parsePobXml(wrap(`<Notes>${'x'.repeat(limit)}</Notes>`)), null, 'over the size limit');
  // A reader that rescans the rest of the text for every mark needs minutes for this.
  assert.ok(performance.now() - started < 15_000);
});

// ---------------------------------------------------------------- Budgets and shopping prices

test('RC14 a budget range is capped at its upper end and a real negative is refused', () => {
  for (const text of ['10 - 20 ex', '10-20 ex', '10 – 20 ex', '10–20 ex', '10 to 20 ex', '10 ex - 20 ex']) {
    const cap = parseBudgetToTradeCap(text, 300);
    assert.deepEqual([cap.label, cap.currency, cap.maxAmount, cap.maxExalted, cap.insufficientBudget], ['10–20 ex', 'exalted', 20, 20, false], text);
  }
  for (const text of ['1 – 5 div', '1 to 5 div', '1 - 5 divine']) {
    const cap = parseBudgetToTradeCap(text, 300);
    assert.deepEqual([cap.currency, cap.maxAmount, cap.maxExalted, cap.insufficientBudget], ['divine', 5, 1500, false], text);
  }
  for (const text of ['-5 ex', '- 5 ex', '−5 ex', '~-5 ex', '10 - -5 ex', '0 ex', '10 potatoes']) {
    const cap = parseBudgetToTradeCap(text, 300);
    assert.deepEqual([cap.maxAmount, cap.insufficientBudget], [0, true], text);
  }
});

test('RC14 a budget stays in its own currency while no verified exchange rate is known', () => {
  const budgets = { '1 div': 'divine', '2 mirrors': 'mirror', '10 chaos': 'chaos', '3 annul': 'annul', '3 vaal': 'vaal', '4 regal': 'regal', '5 alch': 'alch' };
  for (const [text, currency] of Object.entries(budgets)) {
    for (const rates of [null, {}, { [currency]: 0 }, { [currency]: 'n/a' }]) {
      const { saveUpMin, saveUpMax, ...cap } = parseBudgetToTradeCap(text, null, rates);
      const amount = Number.parseInt(text, 10);
      assert.deepEqual(cap, {
        label: text,
        currency,
        maxAmount: amount,
        maxExalted: null,
        insufficientForTradeCap: false,
        insufficientBudget: false,
        unverifiedRate: true,
        saveUpCurrency: currency,
      });
      assert.ok(saveUpMin > amount && saveUpMax > saveUpMin, text);
    }
  }
  // A number the caller marks as unverified counts as unknown too.
  assert.equal(parseBudgetToTradeCap('1 div', 120, {}, { verifiedRates: false }).maxExalted, null);
  const exalted = parseBudgetToTradeCap('200 ex', null);
  assert.deepEqual([exalted.currency, exalted.maxAmount, exalted.maxExalted, exalted.unverifiedRate, exalted.saveUpCurrency], ['exalted', 200, 200, undefined, 'exalted']);
});

test('RC14 a verified exchange rate is used exactly as given', () => {
  const inExalted = (text, divineRate, rates) => parseBudgetToTradeCap(text, divineRate, rates).maxExalted;
  assert.equal(inExalted('1 div', 8.4), 8.4);
  assert.equal(inExalted('2 div', 12.6), 25.2);
  assert.equal(inExalted('1 div', null, { divine: 8.4 }), 8.4);
  assert.equal(inExalted('100 chaos', null, { chaos: 2.5 }), 250);
  assert.equal(inExalted('100 chaos', null, { 'chaos orb': 2.5 }), 250);
  assert.equal(inExalted('1 mirror', 300, { mirror: 54000 }), 54000);
  // Only a budget that is verified to be worth less than one Exalted Orb is too small to search with.
  assert.equal(parseBudgetToTradeCap('1 regal', null, { regal: 0.75 }).insufficientBudget, true);
  assert.equal(parseBudgetToTradeCap('1 regal', null).insufficientBudget, false);
});

// Walks one shopping option the way the hub does: every item gets a price cap and the next item gets what is left.
function laneASplitBudget(budget, rate, items, { tracked = true } = {}) {
  const budgetCap = parseBudgetToTradeCap(budget, rate);
  const converted = budgetCap.maxExalted !== null;
  const total = converted ? budgetCap.maxExalted : budgetCap.maxAmount;
  let left = total;
  const prices = items.map((item, i) => {
    const price = normalizeShoppingItemPrice({
      item,
      key: 'A',
      itemCount: items.length,
      remainingItems: items.length - i,
      remainingBudgetEx: tracked && converted ? left : null,
      remainingBudgetNative: tracked && !converted ? left : null,
      budgetCap,
      divineExaltedRate: rate,
    });
    left -= converted && price.currency === 'divine' ? price.maxPrice * rate : price.maxPrice;
    return price;
  });
  return { prices, left, total };
}

test('RC14 shopping prices never use a guessed rate and never add up to more than the budget', () => {
  const only = (budget, item) => laneASplitBudget(budget, null, [item]).prices[0];
  assert.deepEqual(only('200 ex', { maxPrice: 2, priceCurrency: 'divine' }), {
    currency: 'exalted', maxPrice: 200, minPrice: null, insufficientBudget: false, unverifiedRate: false,
  });
  assert.deepEqual(only('10 chaos', {}), {
    currency: 'chaos', maxPrice: 10, minPrice: null, insufficientBudget: false, unverifiedRate: true,
  });
  assert.deepEqual(only('1 div', { maxPrice: 60, priceCurrency: 'exalted' }), {
    currency: 'divine', maxPrice: 1, minPrice: null, insufficientBudget: false, unverifiedRate: true,
  });

  const asked = (maxPrice, priceCurrency) => ({ maxPrice, priceCurrency });
  const bundles = [
    [{}, {}, {}],
    [asked(150, 'exalted'), asked(150, 'exalted'), {}],
    [asked(3, 'divine'), asked(3, 'divine'), asked(40, 'exalted'), {}],
    [asked(9999, 'chaos'), asked(0.5, 'mirror'), {}, {}, {}],
  ];
  for (const [budget, rate] of [['200 ex', null], ['200 ex', 8.4], ['200 ex', 300], ['5 div', null], ['5 div', 8.4], ['10 chaos', null], ['1 mirror', null]]) {
    for (const items of bundles) {
      for (const tracked of [true, false]) {
        const { prices, left, total } = laneASplitBudget(budget, rate, items, { tracked });
        const what = JSON.stringify({ budget, rate, tracked, items, prices });
        assert.ok(left >= -total * 1e-9, `overspent: ${what}`);
        assert.ok(prices.every((price) => price.maxPrice > 0 && !price.insufficientBudget), `an item got nothing: ${what}`);
      }
    }
  }
});

test('RC14 the save-up option stays inside its own price window', () => {
  const priceWindow = (budget, rate, item) => {
    const { currency, minPrice, maxPrice } = normalizeShoppingItemPrice({ item, key: 'C', budgetCap: parseBudgetToTradeCap(budget, rate), divineExaltedRate: rate });
    return [currency, minPrice, maxPrice];
  };
  assert.deepEqual(priceWindow('200 ex', null, {}), ['exalted', 250, 480]);
  assert.deepEqual(priceWindow('200 ex', null, { maxPrice: 300, priceCurrency: 'exalted' }), ['exalted', 250, 300]);
  assert.deepEqual(priceWindow('200 ex', null, { maxPrice: 200, priceCurrency: 'exalted' }), ['exalted', 250, 480], 'asked for less than the window');
  assert.deepEqual(priceWindow('200 ex', null, { maxPrice: 300, priceCurrency: 'divine' }), ['exalted', 250, 480], 'no rate for the asked price');
  assert.deepEqual(priceWindow('200 ex', 100, { maxPrice: 3, priceCurrency: 'divine' }), ['divine', 2.5, 3]);
  assert.deepEqual(priceWindow('200 ex', 100, { maxPrice: 300, priceCurrency: 'exalted' }), ['divine', 2.5, 3]);
  assert.deepEqual(priceWindow('10 chaos', null, { maxPrice: 20, priceCurrency: 'chaos' }), ['chaos', 12, 20]);
});

test('RC14 the trade price filter keeps the budget currency or refuses to search', () => {
  const search = (priceCurrency) => ({ category: 'accessory.ring', maxPrice: 3, priceCurrency });
  const options = { exalted: 'exalted', divine: 'divine', Divines: 'divine', mirror: 'mirror', chaos: 'chaos', 'Orb of Annulment': 'annul', vaal: 'vaal', regal: 'regal', alch: 'alch' };
  for (const [currency, option] of Object.entries(options)) {
    const built = buildUpgradeTradeQuery(search(currency));
    assert.deepEqual(built.query.filters.trade_filters.filters.price, { max: 3, option }, currency);
    assert.equal(built.insufficientBudget, undefined, currency);
  }
  for (const currency of ['chance', 'potato']) {
    assert.equal(buildUpgradeTradeQuery(search(currency)).insufficientBudget, true, currency);
    assert.equal(buildTradeSearchUrl(search(currency)), '', currency);
  }
});

// ---------------------------------------------------------------- Trade client

const laneAStats = [
  { id: 'pseudo', entries: [{ id: 'pseudo.pseudo_total_life', text: '+# total maximum Life', type: 'pseudo' }] },
  { id: 'explicit', entries: [
    { id: 'explicit.stat_3299347043', text: '# to maximum Life', type: 'explicit' },
    { id: 'explicit.stat_3372524247', text: '#% to Fire Resistance', type: 'explicit' },
    { id: 'explicit.stat_4220027924', text: '#% to Cold Resistance', type: 'explicit' },
    { id: 'explicit.stat_2250533757', text: '#% increased Movement Speed', type: 'explicit' },
    { id: 'explicit.stat_681332047', text: '#% increased Attack Speed', type: 'explicit' },
    { id: 'explicit.stat_210067635', text: '#% increased Attack Speed (Local)', type: 'explicit' },
    { id: 'explicit.stat_3489782002', text: '# to maximum Energy Shield', type: 'explicit' },
    { id: 'explicit.stat_4052037485', text: '# to maximum Energy Shield (Local)', type: 'explicit' },
  ] },
  { id: 'enchant', entries: [{ id: 'enchant.stat_2954116742|18086', text: 'Allocates Breath of Ice', type: 'enchant' }] },
];
const laneAItems = [
  { id: 'accessory', entries: [{ type: 'Sapphire Ring' }, { type: 'Ruby Ring' }] },
  { id: 'weapon', entries: [{ type: 'Gothic Quarterstaff' }] },
];

function laneATradeClient(t, { stats = laneAStats, items = laneAItems } = {}) {
  const client = new Poe2TradeClient(laneATempDir(t));
  if (stats) client._writeCache('stats', stats);
  if (items) client._writeCache('items', items);
  return client;
}

// Stands in for the trade site behind the client's own fetch calls: each search answers with the next page of listings.
function laneATradeSite(t, pages = [], intercept = null) {
  const calls = [];
  const byId = new Map(pages.flat().map((entry) => [entry.id, entry]));
  let searches = 0;
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    const call = { path: new URL(url).pathname, query: options.body ? JSON.parse(options.body).query : null, signal: options.signal };
    calls.push(call);
    const intercepted = await intercept?.(call, calls.length);
    if (intercepted) return intercepted;
    if (call.path.includes('/search/')) {
      const page = pages[Math.min(searches, pages.length - 1)] || [];
      searches += 1;
      return Response.json({ id: `laneAquery${searches}`, total: page.length, result: page.map((entry) => entry.id) });
    }
    if (call.path.includes('/fetch/')) {
      return Response.json({ result: call.path.split('/fetch/')[1].split(',').map((id) => byId.get(id)) });
    }
    return Response.json({ result: call.path.endsWith('/stats') ? laneAStats : laneAItems });
  });
  return calls;
}

function laneAListing(id, amount, currency, { baseType = 'Sapphire Ring', mods = ['+80 to maximum Life', '+40% to Fire Resistance'], instant = false } = {}) {
  return {
    id,
    listing: {
      indexed: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
      price: { type: '~b/o', amount, currency },
      account: { name: `${id}#1234`, online: {} },
      ...(instant ? { fee: 250 } : {}),
    },
    item: { frameType: 2, rarity: 'Rare', identified: true, name: 'Fixture Loop', typeLine: baseType, baseType, ilvl: 80, explicitMods: mods },
  };
}

const laneAItemText = (baseType, mods, itemClass = 'Rings', properties = []) => [
  `Item Class: ${itemClass}`, 'Rarity: Rare', 'Fixture Loop', baseType,
  '--------', ...properties, 'Item Level: 80', '--------', ...mods,
].join('\n');
const laneARingText = laneAItemText('Sapphire Ring', ['+80 to maximum Life', '+40% to Fire Resistance']);

test('RC14 a price without a verified rate is unknown, never cheap or converted', () => {
  assert.equal(toExaltedEquivalent(1, 'divine', null), null);
  assert.equal(toExaltedEquivalent(1, 'divine'), null);
  assert.equal(toExaltedEquivalent(3, 'chaos', 300), null);
  assert.equal(toExaltedEquivalent(1, 'divine', 8.4), 8.4);
  assert.equal(toExaltedEquivalent(2, 'mirror', null, { mirror: 50000 }), 100000);
  assert.equal(toExaltedEquivalent(0.02, 'exalted', null), 0.02);

  const market = () => [
    { accountName: 'seller-a', amount: 10, currency: 'exalted' },
    ...['b', 'c', 'd', 'e', 'f'].map((id, i) => ({ accountName: `seller-${id}`, amount: 0.5 + i / 100, currency: 'divine' })),
    { accountName: 'seller-g', amount: null, currency: 'unpriced' },
  ];
  // At 8.4 Exalted per Divine the 10 ex listing is the dearest one; without a rate nothing can be said about it.
  const lowRate = scoreWhisperPriceFixRisk(market(), { divineExaltedRate: 8.4 });
  assert.deepEqual([lowRate[0].priceFixRisk.level, lowRate[0].priceFixRisk.anchorEx], ['low', 4.452]);
  assert.ok(!lowRate[0].priceFixRisk.reasons.some((reason) => /exchange rate/.test(reason)), 'an unpriced listing is not a missing rate');
  const noRate = scoreWhisperPriceFixRisk(market(), { divineExaltedRate: null });
  assert.equal(noRate[0].priceFixRisk, null);
  assert.equal(noRate.at(-1).priceFixRisk, null);
  for (const listing of noRate.slice(1, -1)) {
    assert.deepEqual([listing.priceFixRisk.level, listing.priceFixRisk.anchorEx, listing.priceFixRisk.listingEx], ['low', null, null]);
    assert.match(listing.priceFixRisk.reasons[0], /No verified exchange rate/);
  }
});

test('RC14 more shop listings are not judged against a guessed Divine rate', async (t) => {
  const client = laneATradeClient(t);
  const page = Array.from({ length: 11 }, (_, i) => laneAListing(`lanealisting${i}`, 0.5 + i / 100, 'divine'));
  laneATradeSite(t, [page]);
  const first = await client.searchUpgradeListing({ league: laneALeague, category: 'accessory.ring', targetMods: ['+60 to maximum Life'] });
  const more = await client.fetchMoreUpgradeListings({ league: laneALeague, queryId: first.queryId, continuationToken: first.continuationToken, ids: first.extraListingIds });
  assert.equal(first.listings.length, 10);
  assert.equal(more.listings.length, 1);
  for (const listing of [...first.listings, ...more.listings]) {
    assert.deepEqual([listing.priceFixRisk.anchorEx, listing.priceFixRisk.listingEx], [null, null]);
  }

  // The first page sets a market price in Exalted, which says nothing about half a Divine without a rate.
  const mixed = laneATradeClient(t);
  laneATradeSite(t, [[...Array.from({ length: 10 }, (_, i) => laneAListing(`laneaexalted${i}`, 50 + i, 'exalted')), laneAListing('laneadivine', 0.5, 'divine')]]);
  const page1 = await mixed.searchUpgradeListing({ league: laneALeague, category: 'accessory.ring' });
  const page2 = await mixed.fetchMoreUpgradeListings({ league: laneALeague, queryId: page1.queryId, continuationToken: page1.continuationToken, ids: page1.extraListingIds });
  const { level, anchorEx } = page2.listings[0].priceFixRisk;
  assert.deepEqual([page1.listings[0].priceFixRisk.anchorEx, level, anchorEx], [54, 'low', null]);

  // Listings with an unknown rate do not hide the prices on the first page that are known.
  const merchants = [...Array.from({ length: 8 }, (_, i) => laneAListing(`laneamerchant${i}`, 1, 'divine', { instant: true })),
    laneAListing('laneamerchant8', 100, 'exalted', { instant: true }), laneAListing('laneamerchant9', 110, 'exalted', { instant: true })];
  laneATradeSite(t, [[...merchants, laneAListing('laneacheap', 20, 'exalted')]]);
  const client3 = laneATradeClient(t);
  const shop = await client3.searchUpgradeListing({ league: laneALeague, category: 'accessory.ring' });
  const next = await client3.fetchMoreUpgradeListings({ league: laneALeague, queryId: shop.queryId, continuationToken: shop.continuationToken, ids: shop.extraListingIds });
  assert.equal(next.listings[0].priceFixRisk.anchorEx, 110);
});

test('RC14 the link for a shop search without matches opens that same search', async (t) => {
  const calls = laneATradeSite(t);
  const { tradeUrl } = await laneATradeClient(t).searchUpgradeListing({ league: laneALeague, category: 'accessory.ring', targetMods: ['+60 to maximum Life'], maxPrice: 2, priceCurrency: 'divine' });
  assert.deepEqual(JSON.parse(zlib.gunzipSync(Buffer.from(tradeUrl.split('/').at(-1), 'base64url'))), calls[0].query);
});

test('RC14 verified rates reach every whisper price check', async (t) => {
  const page = [...Array.from({ length: 10 }, (_, i) => laneAListing(`laneachaos${i}`, 40 + i, 'chaos')), laneAListing('laneachaosmore', 40, 'chaos')];
  const rates = { divineExaltedRate: 300, currencyRatesMap: { chaos: 2.5 } };
  const client = laneATradeClient(t);
  laneATradeSite(t, [page]);
  const shop = await client.searchUpgradeListing({ league: laneALeague, category: 'accessory.ring', ...rates });
  const more = await client.fetchMoreUpgradeListings({ league: laneALeague, queryId: shop.queryId, continuationToken: shop.continuationToken, ids: shop.extraListingIds, ...rates });
  const check = await client.search({ league: laneALeague, parsedItem: parsePoe2Item(laneARingText), ...rates });
  for (const { listings } of [shop, more, check]) assert.equal(listings[0].priceFixRisk.listingEx, 100);
});

test('RC14 a price check keeps the value of very small quotes', async (t) => {
  const client = laneATradeClient(t);
  laneATradeSite(t, [[laneAListing('lanealow', 0.004, 'divine'), laneAListing('laneahigh', 0.006, 'divine')]]);
  const { summary } = await client.search({ league: laneALeague, parsedItem: parsePoe2Item(laneARingText) });
  assert.deepEqual(summary, { currency: 'divine', min: 0.004, median: 0.005, max: 0.006, sampleSize: 2 });

  laneATradeSite(t, [[laneAListing('laneaten', 0.1, 'divine'), laneAListing('laneatwenty', 0.2, 'divine')]]);
  assert.equal((await client.search({ league: laneALeague, parsedItem: parsePoe2Item(laneARingText) })).summary.median, 0.15);
});

test('RC14 a magic weapon name is matched with weapon bases first', async (t) => {
  const items = [{ id: 'accessory', entries: [{ type: 'Sapphire Ring' }] }, { id: 'weapon', entries: [{ type: 'Ashen Staff' }] }];
  const { baseType, groupId } = await laneATradeClient(t, { items }).resolveCanonicalBaseType({ itemClass: 'Staves', rarity: 'Magic', baseType: 'Ashen Staff of the Sapphire Ring' });
  assert.deepEqual([baseType, groupId], ['Ashen Staff', 'weapon']);
});

test('RC14 a price check picks the local modifier for every weapon and armour class', async (t) => {
  const client = laneATradeClient(t);
  for (const [itemClass, mod, id] of [
    ['Staves', '15% increased Attack Speed', 'explicit.stat_210067635'],
    ['Quarterstaves', '15% increased Attack Speed', 'explicit.stat_210067635'],
    ['Gloves', '15% increased Attack Speed', 'explicit.stat_681332047'],
    ['Foci', '+40 to maximum Energy Shield', 'explicit.stat_4052037485'],
    ['Body Armours', '+40 to maximum Energy Shield', 'explicit.stat_4052037485'],
    ['Rings', '+40 to maximum Energy Shield', 'explicit.stat_3489782002'],
    ['Quivers', '+40 to maximum Energy Shield', 'explicit.stat_3489782002'],
  ]) {
    const { mods } = await client.matchItemMods(parsePoe2Item(laneAItemText('Unlisted Base', [mod], itemClass)));
    assert.deepEqual(mods.map((entry) => entry.tradeStatId), [id], itemClass);
  }
});

test('RC14 P2 official stats that share one wording are told apart by the item that carries them', async (t) => {
  const explicit = (ids, text) => ids.map((id) => ({ id: `explicit.stat_${id}`, text, type: 'explicit' }));
  const entries = [
    ...explicit([2375316951, 587431675], '#% increased Critical Hit Chance'),
    ...explicit([1416406066, 3984865854], '#% increased Spirit'),
    ...explicit([2886964002, 3217704906, 586295982], '#% more Spell Damage'),
    ...explicit([2704225257, 3981240776], '# to Spirit'),
    ...explicit([1379411836, 2897413282], '# to all Attributes'),
  ];
  const clients = [entries, [...entries].reverse()].map((list) => laneATradeClient(t, { stats: [{ id: 'explicit', entries: list }] }));
  const categories = { Bows: 'weapon.bow', Quivers: 'armour.quiver', Amulets: 'accessory.amulet', Gloves: 'armour.gloves', Jewels: 'jewel', Sceptres: 'weapon.sceptre', Quarterstaves: 'weapon.warstaff', Wands: 'weapon.wand', Staves: 'weapon.staff', Foci: 'armour.focus', 'Body Armours': 'armour.chest', Rings: 'accessory.ring' };
  for (const [mod, carriers] of Object.entries({
    '30% increased Critical Hit Chance': { Bows: 2375316951, Quivers: 587431675, Amulets: 587431675, Gloves: 587431675, Jewels: 587431675 },
    '30% increased Spirit': { Sceptres: 3984865854, Quarterstaves: 1416406066 },
    '30% more Spell Damage': { Wands: 586295982, Staves: 2886964002, Foci: 3217704906 },
    '+30 to Spirit': { Amulets: 3981240776, 'Body Armours': 3981240776 },
    '+30 to all Attributes': { Rings: 1379411836 },
  })) {
    for (const [itemClass, number] of Object.entries(carriers)) {
      const id = `explicit.stat_${number}`;
      const search = (targetMod, statsIndex) => {
        const { query, unresolvedTargetMods } = buildUpgradeTradeQuery({ category: categories[itemClass], targetMods: [targetMod], statsIndex });
        return [query.stats[0].filters.map((filter) => filter.id), unresolvedTargetMods.length];
      };
      for (const client of clients) {
        const { mods } = await client.matchItemMods(parsePoe2Item(laneAItemText('Unlisted Base', [mod], itemClass)));
        assert.deepEqual(mods.map((entry) => entry.tradeStatId), [id], `price check: ${mod} on ${itemClass}`);
        assert.deepEqual(search(mod, client.statsIndex), [[id], 0], `upgrade search: ${mod} on ${itemClass}`);
      }
      assert.deepEqual(search(mod, null), [[id], 0], `without the official list: ${mod} on ${itemClass}`);
    }
  }
  // An id that the item cannot carry is reported instead of finding nothing.
  for (const [category, number, template] of [
    ['weapon.bow', 587431675, '#% increased Critical Hit Chance'],
    ['accessory.amulet', 2375316951, '#% increased Critical Hit Chance'],
    ['weapon.sceptre', 1416406066, '#% increased Spirit'],
    ['weapon.wand', 2886964002, '#% more Spell Damage'],
  ]) {
    for (const statsIndex of [clients[0].statsIndex, null]) {
      const { query, unresolvedTargetMods } = buildUpgradeTradeQuery({ category, targetMods: [{ id: `explicit.stat_${number}`, template, min: 20 }], statsIndex });
      assert.deepEqual([query.stats[0].filters, unresolvedTargetMods], [[], [template]], category);
    }
  }
});

test('RC14 a price check tells runes and modifiers of unique items from the ones that roll', async (t) => {
  const client = laneATradeClient(t, { stats: [
    { id: 'explicit', entries: [
      { id: 'explicit.stat_3299347043', text: '# to maximum Life', type: 'explicit' },
      { id: 'explicit.stat_2933846633', text: 'Dazes on Hit', type: 'explicit' }, { id: 'explicit.stat_3146310524', text: 'Dazes on Hit', type: 'explicit' },
    ] },
    { id: 'fractured', entries: [{ id: 'fractured.stat_3146310524', text: 'Dazes on Hit', type: 'fractured' }] },
    { id: 'augment', entries: [{ id: 'rune.stat_3299347043', text: '# to maximum Life', type: 'augment' }] },
  ] });
  const ids = async (...mods) => (await client.matchItemMods(parsePoe2Item(laneAItemText('Gothic Quarterstaff', mods, 'Quarterstaves')))).mods.map((mod) => mod.tradeStatId);
  assert.deepEqual(await ids('+20 to maximum Life (rune)', '+80 to maximum Life', 'Dazes on Hit'), ['rune.stat_3299347043', 'explicit.stat_3299347043', 'explicit.stat_3146310524']);
  const unique = parsePoe2Item(laneAItemText('Gothic Quarterstaff', ['Dazes on Hit'], 'Quarterstaves').replace('Rarity: Rare', 'Rarity: Unique'));
  assert.deepEqual((await client.matchItemMods(unique)).mods.map((mod) => mod.tradeStatId), ['explicit.stat_2933846633']);
  const { query } = buildUpgradeTradeQuery({ category: 'weapon.warstaff', targetMods: ['Dazes on Hit'], statsIndex: client.statsIndex });
  assert.deepEqual(query.stats[0].filters.map((filter) => filter.id), ['explicit.stat_3146310524']);
});

test('RC14 a price check on an unknown weapon base searches its own weapon class', async (t) => {
  const classes = { Quarterstaves: 'weapon.warstaff', Staves: 'weapon.staff', Foci: 'armour.focus', Talismans: 'weapon.talisman', Spears: 'weapon.spear', 'Two Hand Maces': 'weapon.twomace' };
  const client = laneATradeClient(t);
  const calls = laneATradeSite(t);
  for (const [itemClass, category] of Object.entries(classes)) {
    const parsedItem = parsePoe2Item(laneAItemText('Unlisted Base', [], itemClass));
    await client.search({ league: laneALeague, parsedItem });
    const { query } = calls.at(-1);
    assert.deepEqual([query.type, query.filters.type_filters.filters.category?.option], [undefined, category], itemClass);
  }
});

test('RC14 a modifier id that contradicts its wording or the item is reported, not searched', async (t) => {
  const statsIndex = await laneATradeClient(t)._ensureStatsIndex();
  const life = 'explicit.stat_3299347043', fire = 'explicit.stat_3372524247', moveSpeed = 'explicit.stat_2250533757';
  const globalSpeed = 'explicit.stat_681332047', localSpeed = 'explicit.stat_210067635';
  const speed = '#% increased Attack Speed';
  const resolve = (mod, category, index) => buildUpgradeTradeQuery({ category, targetMods: [mod], statsIndex: index });
  for (const index of [statsIndex, null]) {
    for (const [mod, category] of [
      [{ id: globalSpeed, template: speed, min: 15 }, 'weapon.bow'],
      [{ id: globalSpeed, min: 15 }, 'weapon.bow'],
      [{ id: localSpeed, template: speed, min: 15 }, 'armour.gloves'],
      [{ id: globalSpeed, template: `${speed} (Local)`, min: 15 }, ''],
      [{ template: `${speed} (Local)`, min: 15 }, 'armour.gloves'],
      [{ id: fire, template: '+35% Cold Res', min: 35 }, 'accessory.ring'],
      [{ id: moveSpeed, template: '+80 Life', min: 80 }, 'armour.boots'],
      [{ id: 'explicit.stat_9999999999', template: '+# to maximum Life', min: 80 }, 'accessory.ring'],
    ]) {
      const built = resolve(mod, category, index);
      const what = JSON.stringify({ mod, category, listLoaded: Boolean(index) });
      assert.deepEqual(built.query.stats[0].filters, [], what);
      assert.deepEqual([built.requestedModCount, built.resolvedModCount, built.unresolvedTargetMods], [1, 0, [mod.template || mod.id]], what);
    }
    for (const [mod, category, id] of [
      [{ id: localSpeed, template: speed, min: 15 }, 'weapon.bow', localSpeed],
      [{ id: globalSpeed, template: speed, min: 15 }, 'armour.gloves', globalSpeed],
      [{ template: speed, min: 15 }, 'weapon.bow', localSpeed],
      [{ template: speed, min: 15 }, 'armour.gloves', globalSpeed],
      [{ id: life, template: '+80 Life', min: 15 }, 'accessory.ring', life],
    ]) {
      const built = resolve(mod, category, index);
      const what = JSON.stringify({ mod, category, listLoaded: Boolean(index) });
      assert.deepEqual(built.query.stats[0].filters, [{ id, value: { min: 15 }, disabled: false }], what);
      assert.deepEqual([built.resolvedModCount, built.unresolvedTargetMods], [1, []], what);
    }
  }
  // Once the official list is there, an id that is not on it is not used, even without any wording to compare.
  assert.deepEqual(resolve({ id: 'explicit.stat_1234567890', min: 15 }, 'accessory.ring', statsIndex).unresolvedTargetMods, ['explicit.stat_1234567890']);
});

test('RC14 an item title names the item class when no category is given', () => {
  const idFor = (title, mod) => buildUpgradeTradeQuery({ title, targetMods: [mod] }).query.stats[0].filters[0]?.id;
  const speed = '#% increased Attack Speed', shield = '+# to maximum Energy Shield';
  for (const title of ['Rare Quarterstaves', 'Fast Warstaff', 'Rare Talismans', 'Rare Spears']) assert.equal(idFor(title, speed), 'explicit.stat_210067635', title);
  for (const title of ['Rare Quivers', 'Rare Rings']) assert.equal(idFor(title, speed), 'explicit.stat_681332047', title);
  for (const title of ['Rare Foci', 'Rare Focus', 'Rare Bucklers']) assert.equal(idFor(title, shield), 'explicit.stat_4052037485', title);

  const baseFilters = (title) => buildUpgradeTradeQuery({ title }).query.filters.equipment_filters?.filters;
  assert.deepEqual(baseFilters('Foci with 200+ ES'), { es: { min: 200 } });
  assert.deepEqual(baseFilters('Quarterstaves with 300+ DPS'), { dps: { min: 300 } });
});

test('RC14 a valid modifier id survives while the trade stat list is not loaded', () => {
  const idsFor = (mod) => buildUpgradeTradeQuery({ category: 'accessory.amulet', targetMods: [mod] }).query.stats[0].filters.map((filter) => filter.id);
  for (const [id, template] of [
    ['explicit.stat_1234567890', undefined],
    ['implicit.stat_3299347043', '+# to maximum Life'],
    ['fractured.stat_3299347043', '+80 to maximum Life'],
    ['pseudo.pseudo_total_life', '+# to maximum Life'],
    ['enchant.stat_2954116742|18086', 'Allocates Breath of Ice'],
  ]) {
    assert.deepEqual(idsFor({ id, template, min: 1 }), [id]);
  }
  for (const id of ['explicit.maximum_life', 'explicit.stat_9999999999', 'foo.stat_3299347043', 'explicit.constructor', 'stat_3299347043']) {
    assert.deepEqual(idsFor({ id, min: 1 }), [], id);
  }
  assert.deepEqual(idsFor({ template: 'constructor' }), []);
});

test('RC14 the first shop search already uses the trade stat list it has just loaded', async (t) => {
  const client = laneATradeClient(t, { stats: null });
  const calls = laneATradeSite(t);
  const result = await client.searchUpgradeListing({ league: laneALeague, category: 'accessory.amulet', targetMods: ['Allocates Breath of Ice'] });
  assert.deepEqual(calls[1].query.stats[0].filters.map((filter) => filter.id), ['enchant.stat_2954116742|18086']);
  assert.deepEqual(result.unresolvedTargetMods, []);
});

test('RC14 an unusable budget is refused before the first network call', async (t) => {
  const client = laneATradeClient(t, { stats: null, items: null });
  const calls = laneATradeSite(t);
  for (const price of [{ maxPrice: 0 }, { maxPrice: -5 }, { maxPrice: 'abc' }, { maxPrice: 3, priceCurrency: 'chance' }]) {
    const result = await client.searchUpgradeListing({ league: laneALeague, category: 'accessory.ring', targetMods: ['+60 to maximum Life'], ...price });
    assert.deepEqual(calls, [], JSON.stringify(price));
    assert.deepEqual([result.insufficientBudget, result.tradeUrl, result.listings], [true, null, []], JSON.stringify(price));
  }
});

// ---------------------------------------------------------------- Cancelling trade calls

const laneAAborted = { name: 'AbortError' };
const laneAShop = { league: laneALeague, category: 'accessory.ring', targetMods: ['+60 to maximum Life'] };

test('RC14 a cancelled trade call sends nothing and can be repeated later', { timeout: 20_000 }, async (t) => {
  const client = laneATradeClient(t);
  const page = Array.from({ length: 12 }, (_, i) => laneAListing(`lanealisting${i}`, 5 + i, 'exalted'));
  const calls = laneATradeSite(t, [page]);
  const first = await client.searchUpgradeListing(laneAShop);
  const nextPage = { league: laneALeague, queryId: first.queryId, continuationToken: first.continuationToken, ids: first.extraListingIds };
  const sentBefore = calls.length;

  const signal = AbortSignal.abort(new Error('the player changed character'));
  await assert.rejects(client.searchUpgradeListing({ ...laneAShop, signal }), laneAAborted);
  await assert.rejects(client.fetchMoreUpgradeListings({ ...nextPage, signal }), laneAAborted);
  await assert.rejects(client.search({ league: laneALeague, parsedItem: parsePoe2Item(laneARingText), signal }), laneAAborted);
  assert.equal(calls.length, sentBefore);

  const more = await client.fetchMoreUpgradeListings(nextPage);
  assert.deepEqual([more.ok, more.listings.length], [true, 2]);
});

test('RC14 cancelling ends a trade call at whatever step it has reached', { timeout: 20_000 }, async (t) => {
  // Cancels while request number `at` is under way and returns how many requests were sent in total.
  const cancelDuring = async (client, at, run) => {
    const controller = new AbortController();
    let underWay;
    const calls = laneATradeSite(t, [[laneAListing('laneaone', 5, 'exalted')]], (call, n) => {
      if (n !== at) return null;
      underWay = call.signal;
      return new Promise((resolve, reject) => {
        call.signal.addEventListener('abort', () => reject(call.signal.reason));
        controller.abort();
      });
    });
    await assert.rejects(run(client, controller.signal), laneAAborted);
    assert.equal(underWay.aborted, true, 'the open connection closes too');
    return calls.length;
  };
  const shop = (client, signal) => client.searchUpgradeListing({ ...laneAShop, signal });
  const check = (client, signal) => client.search({ league: laneALeague, parsedItem: parsePoe2Item(laneARingText), signal });
  for (const [run, at, options] of [
    [shop, 1, { stats: null }], // the stat list
    [shop, 1], // the search
    [shop, 2], // the listings
    [check, 1, { items: null }], // the base type list
    [check, 1],
    [check, 2],
  ]) {
    const client = laneATradeClient(t, options);
    assert.equal(await cancelDuring(client, at, run), at);
    assert.deepEqual([client.cooldownUntil, client.pacingUntil, client.getAutoPriceRateLimit().retryAfterMs], [0, 0, 0]);
  }
});

test('RC14 cancelling a trade call ends its rate-limit waits at once', { timeout: 20_000 }, async (t) => {
  const timers = () => process.getActiveResourcesInfo().filter((kind) => kind === 'Timeout').length;
  const timersBefore = timers();
  const started = Date.now();
  const paced = laneATradeClient(t);
  paced.pacingUntil = Date.now() + 12_000;
  const pacedCalls = laneATradeSite(t);
  const pacedAbort = new AbortController();
  const pacedSearch = paced.searchUpgradeListing({ ...laneAShop, signal: pacedAbort.signal });
  setTimeout(() => pacedAbort.abort(), 20);
  await assert.rejects(pacedSearch, laneAAborted);
  assert.equal(pacedCalls.length, 0);

  // The site asked for a short pause, so the client waits before its one retry.
  const limited = laneATradeClient(t);
  const limitedAbort = new AbortController();
  const limitedCalls = laneATradeSite(t, [], () => {
    setTimeout(() => limitedAbort.abort(), 20);
    return new Response('{}', { status: 429, headers: { 'Retry-After': '4' } });
  });
  await assert.rejects(limited.searchUpgradeListing({ ...laneAShop, signal: limitedAbort.signal }), laneAAborted);
  assert.equal(limitedCalls.length, 1);
  assert.ok(Date.now() - started < 3000);
  assert.ok(timers() <= timersBefore, 'a cancelled wait must not keep the process alive');

  const laterCalls = laneATradeSite(t);
  const { signal } = new AbortController();
  paced.pacingUntil = Date.now() + 20;
  await paced.searchUpgradeListing({ ...laneAShop, signal });
  assert.ok(laterCalls.length > 0);
  assert.deepEqual(getEventListeners(signal, 'abort'), [], 'a finished wait must not stay on the signal');
});

test('RC14 a cancelled base type lookup is not mistaken for an empty item list', async (t) => {
  const controller = new AbortController();
  laneATradeSite(t, [], () => { controller.abort(); });
  await assert.rejects(laneATradeClient(t, { items: null }).resolveCanonicalBaseType(parsePoe2Item(laneARingText), { signal: controller.signal }), laneAAborted);
});

test('RC14 an answer that arrives after cancelling is not cached or listed', async (t) => {
  const client = laneATradeClient(t, { stats: null });
  const controller = new AbortController();
  const page = Array.from({ length: 12 }, (_, i) => laneAListing(`lanealisting${i}`, 5 + i, 'exalted'));
  laneATradeSite(t, [page], () => { controller.abort(); });
  await assert.rejects(client.searchUpgradeListing({ ...laneAShop, signal: controller.signal }), laneAAborted);
  assert.equal(client._readCache('stats'), null);
  assert.equal(client.statsIndex, null);
  assert.equal(client._continuationCache?.size || 0, 0);
});

// ---------------------------------------------------------------- poe.ninja prices

function laneACurrencyClient(t, pages) {
  const requests = [];
  const client = new CurrencyRatesClient(laneATempDir(t), {
    fetchImpl: async (url, { headers }) => {
      const type = new URL(url).searchParams.get('type');
      requests.push({ type, etag: headers['If-None-Match'] || null });
      if (!pages[type]) throw new Error('offline');
      return Response.json(pages[type], { headers: { ETag: '"page-1"' } });
    },
  });
  return { client, requests };
}

const laneACurrencyPage = (core, chaos = 0.0041234) => ({
  core: { items: [{ id: 'chaos', name: 'Chaos Orb' }, { id: 'divine', name: 'Divine Orb' }], ...core },
  lines: [{ id: 'chaos', primaryValue: chaos }, { id: 'broken-row', primaryValue: -1 }],
});

test('RC14 poe.ninja prices are converted only with a rate their own page states', async (t) => {
  for (const [core, expected] of [
    [{ primary: 'divine', rates: { exalted: 8.4 } }, { rate: 8.4, chaosEx: 0.0346366, unit: 'divine' }],
    [{ primary: 'exalted', rates: { divine: 0.125 } }, { rate: 8, chaosEx: 0.0041234, unit: 'exalted' }],
    [{ primary: 'chaos', rates: { exalted: 0.4, divine: 0.04 } }, { rate: 10, chaosEx: 0.00164936, unit: 'chaos' }],
    [{ primary: 'chaos', rates: {} }, { rate: null, chaosEx: null, unit: 'chaos' }],
    [{ primary: 'divine', rates: {} }, { rate: null, chaosEx: null, unit: 'divine' }],
    [{ rates: { exalted: 120 } }, { rate: null, chaosEx: null, unit: null }],
  ]) {
    const { client } = laneACurrencyClient(t, { Currency: laneACurrencyPage(core) });
    const page = await client.getCategory(laneALeague, 'Currency');
    const chaos = page.rates.find((row) => row.id === 'chaos');
    assert.deepEqual(
      { rate: page.divineExaltedRate, chaosEx: chaos.exaltedValue, unit: chaos.primaryCurrency, verified: page.exaltedConversionVerified },
      { ...expected, verified: expected.chaosEx !== null },
      JSON.stringify(core)
    );
    assert.equal(chaos.primaryValue, 0.0041234);
    assert.ok(!page.rates.some((row) => row.id === 'broken-row'));
    // The page lists no Divine Orb, so its row comes from the stated rate or stays away.
    assert.equal(page.rates.find((row) => row.id === 'divine')?.exaltedValue ?? null, expected.rate);
  }
  const { client } = laneACurrencyClient(t, {});
  const offline = await client.getCategory(laneALeague, 'Currency');
  assert.deepEqual([offline.divineExaltedRate, offline.exaltedConversionVerified, offline.rates], [null, false, []]);
});

test('RC14 unique item prices are converted only with a rate their own page states', async (t) => {
  for (const [core, expected] of [
    [{ primary: 'divine', rates: { exalted: 8.4 } }, { ex: 16.8, unit: 'divine' }],
    [{ primary: 'divine', rates: {} }, { ex: null, unit: 'divine' }],
    [{ rates: { exalted: 120 } }, { ex: null, unit: null }],
  ]) {
    const lines = [{ id: 1, name: 'Fixture Relic', primaryValue: 2 }, { id: 2, name: 'Broken Row', primaryValue: -2 }];
    const { client } = laneACurrencyClient(t, { UniqueWeapons: { core, lines } });
    const { rates } = await client.getCategory(laneALeague, 'UniqueWeapons');
    assert.deepEqual(rates.map((row) => ({ ex: row.exaltedValue, unit: row.primaryCurrency })), [expected], JSON.stringify(core));
  }
});

test('RC14 a price page saved by an older version is fetched again, not reused or revalidated', async (t) => {
  const uniques = { core: { primary: 'exalted', rates: {} }, lines: [{ id: 1, name: 'Fixture Relic', primaryValue: 2 }] };
  const { client, requests } = laneACurrencyClient(t, { Currency: laneACurrencyPage({ primary: 'divine', rates: { exalted: 8.4 } }), UniqueWeapons: uniques, UniqueArmours: uniques });
  await client.getCategory(laneALeague, 'Currency');
  assert.equal((await client.getCategory(laneALeague, 'UniqueWeapons')).divineExaltedRate, 8.4, 'known from the Currency page');
  const file = client._cachePath(laneALeague, 'Currency');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  Object.assign(saved.data, { schemaVersion: 2, divineExaltedRate: 120 });
  fs.writeFileSync(file, JSON.stringify(saved));

  assert.equal((await client.getCategory(laneALeague, 'UniqueArmours')).divineExaltedRate, null, 'the old Currency page is no source either');
  assert.equal((await client.getCategory(laneALeague, 'Currency')).divineExaltedRate, 8.4);
  assert.deepEqual(requests.filter(({ type }) => type === 'Currency'), [{ type: 'Currency', etag: null }, { type: 'Currency', etag: null }]);
  const sent = requests.length;
  assert.equal((await client.getCategory(laneALeague, 'Currency')).cached, true);
  assert.equal(requests.length, sent);
});

test('RC14 the unique price lookup knows every equipment class', async (t) => {
  const pages = {};
  for (const type of ['UniqueWeapons', 'UniqueArmours', 'UniqueAccessories']) {
    pages[type] = { core: { primary: 'exalted', rates: {} }, lines: [{ id: type, name: 'Fixture Relic', baseType: type, primaryValue: 7 }] };
  }
  const { client, requests } = laneACurrencyClient(t, pages);
  const classes = {
    UniqueWeapons: ['Staves', 'Staff', 'Quarterstaves', 'Quarterstaff', 'Warstaves', 'Warstaff', 'Talismans', 'Spears', 'Flails', 'Bows', 'Crossbows', 'Sceptres', 'Wands', 'Traps', 'Claws', 'Daggers',
      'One Hand Maces', 'Two Hand Maces', 'One Hand Swords', 'Two Hand Swords', 'One Hand Axes', 'Two Hand Axes', 'Mace', 'Swords', 'Axe'],
    UniqueArmours: ['Foci', 'Focus', 'Shields', 'Bucklers', 'Quivers', 'Body Armours', 'Helmets', 'Gloves', 'Boots'],
    UniqueAccessories: ['Rings', 'Amulets', 'Belts'],
  };
  for (const [type, names] of Object.entries(classes)) {
    for (const itemClass of names) {
      const hit = await client.lookupItem(laneALeague, 'Fixture Relic', itemClass, null, 'Unique');
      assert.deepEqual([hit?.baseType, hit?.exaltedValue], [type, 7], itemClass);
    }
  }
  // poe.ninja has no prices for rolled gear, so a rare item asks for nothing, whatever word its name contains.
  const sent = requests.length;
  for (const itemClass of Object.values(classes).flat()) assert.equal(await client.lookupItem(laneALeague, 'Fixture Shard', itemClass, null, 'Rare'), null);
  assert.equal(requests.length, sent);
});

// ---------------------------------------------------------------- Rare auto pricer

const laneAComparables = (item, amount, currency = 'exalted', count = 6) => Array.from({ length: count }, (_, i) => ({
  id: `lane-a-${item.baseType}-${i}`, amount, currency, accountName: `seller-${item.baseType}-${i}`, indexed: new Date().toISOString(), isInstantBuyout: true, item,
}));

test('RC14 automatic prices keep small amounts and convert only with verified rates', () => {
  const item = parsePoe2Item(laneARingText);
  const price = (amount, currency, rates) => debiasAndPriceComparables(item, laneAComparables(item, amount, currency), { currencyRates: { exaltedConversionVerified: true, ...rates } });

  const { band, comparables } = price(0.0004, 'divine', { divineExaltedRate: 8.4 });
  assert.deepEqual([band.fastSellEx, band.fairMarketEx, band.patientAskEx, comparables[0].priceEx], [0.003, 0.0034, 0.0034, 0.0034]);
  assert.deepEqual([band.displayFair, band.fairMarketDiv], ['0.0034 Ex', 0.0004]);
  const larger = price(2.5, 'divine', { divineExaltedRate: 8.4 }).band;
  assert.deepEqual([larger.fairMarketEx, larger.displayFair], [21, '2.5 Div']);
  // poe.ninja rows carry the trade site's own currency id next to the display name.
  assert.equal(price(4, 'aug', { rates: [{ id: 'aug', name: 'Orb of Augmentation', exaltedValue: 0.05 }] }).band.fairMarketEx, 0.2);

  const unknown = price(2, 'divine', {});
  assert.deepEqual([unknown.band.fairMarketEx, unknown.divineExaltedRate, unknown.comparables], [null, null, []]);

  // Cheap runes and cheap uniques are shown with their price, not as "0 Ex".
  const helmet = parsePoe2Item(laneAItemText('Iron Hat', ['+80 to maximum Life'], 'Helmets', ['Quality: +20%', 'Energy Shield: 100', 'Sockets: S']));
  const rune = { exaltedConversionVerified: true, rates: [{ id: 'iron-rune', name: 'Iron Rune', exaltedValue: 0.002 }] };
  assert.ok(debiasAndPriceComparables(helmet, laneAComparables(helmet, 1), { currencyRates: rune }).drivers.includes('Live Iron Rune quote (0.002 Ex)'));
  const amulet = (level) => parsePoe2Item(laneAItemText('Gold Amulet', [`+${level} to Level of all Cold Spell Skills`], 'Amulets'));
  const uniquePrices = [{ item: { ...amulet(3), rarity: 'Unique', name: 'Fixture Relic' }, priceEx: 0.004 }];
  assert.match(debiasAndPriceComparables(amulet(2), laneAComparables(amulet(2), 1), { uniquePrices }).uniqueCeilingWarning, /Fixture Relic .* at 0\.004 Ex/);
});

test('RC14 only a rare item with similar key stats is compared with other bases, at half weight', () => {
  const currencyRates = { exaltedConversionVerified: true, divineExaltedRate: 300 };
  const price = (item, ...groups) => debiasAndPriceComparables(item, groups.flat(), { currencyRates });
  const gear = (baseType, mods, itemClass) => parsePoe2Item(laneAItemText(baseType, mods, itemClass));
  const ring = parsePoe2Item(laneARingText);
  const similar = gear('Ruby Ring', ['+50 to maximum Life', '+25% to Fire Resistance']);
  assert.equal(price(ring, laneAComparables(ring, 20)).confidence.level, 'green');
  const { band, confidence } = price(ring, laneAComparables(similar, 20));
  assert.deepEqual([band.fairMarketEx, confidence.level], [20, 'amber']);
  assert.match(confidence.reason, /other base types/);

  for (const [why, target, other] of [
    ['much weaker', ring, gear('Ruby Ring', ['+80 to maximum Life', '+15% to Fire Resistance'])],
    ['a key stat missing', ring, gear('Ruby Ring', ['+80 to maximum Life'])],
    ['magic items', { ...ring, rarity: 'Magic' }, { ...similar, rarity: 'Magic' }],
    ['nothing to compare', gear('Sapphire Ring', ['10% increased Light Radius']), similar],
    ['jewels', gear('Emerald', ['12% increased Attack Speed'], 'Jewels'), gear('Ruby', ['12% increased Attack Speed'], 'Jewels')],
  ]) assert.equal(price(target, laneAComparables(other, 20)).band.fairMarketEx, null, why);

  assert.equal(price(ring, laneAComparables(ring, 10, 'exalted', 5), laneAComparables(similar, 30, 'exalted', 7)).band.fairMarketEx, 10);
});

test('RC14 a relaxed rare search prices similar items on other bases at reduced confidence', async (t) => {
  const autoPrice = async (mods) => {
    const similar = Array.from({ length: 6 }, (_, i) => laneAListing(`lanearuby${i}`, 20 + i, 'exalted', { baseType: 'Ruby Ring', mods, instant: true }));
    const calls = laneATradeSite(t, [[], similar]);
    const result = await laneATradeClient(t).autoPriceItem(parsePoe2Item(laneARingText), {
      league: laneALeague, currencyRates: { exaltedConversionVerified: true, divineExaltedRate: 300, rates: [] },
    });
    const searches = calls.filter((call) => call.query);
    assert.deepEqual(searches.map(({ query }) => [query.type, query.filters.type_filters.filters.category.option]), [['Sapphire Ring', 'accessory.ring'], [undefined, 'accessory.ring']]);
    return result;
  };

  const priced = await autoPrice(['+70 to maximum Life', '+35% to Fire Resistance']);
  assert.ok(priced.band.fairMarketEx >= 20 && priced.band.fairMarketEx <= 25, String(priced.band.fairMarketEx));
  assert.equal(priced.noExactModMatches, true);
  assert.equal(priced.confidence.level, 'red');
  assert.match(priced.confidence.reason, /weaker rolls were compared.*other base types/);
  assert.ok(priced.comparables.length > 0 && priced.comparables.every((row) => row.deltas[0] === 'Other base: Ruby Ring'));
  assert.match(priced.queryMeta.rateLimitNote, /lower stat minimums and other bases of the same class/);

  // Another base without this ring's key stats says nothing about its price.
  const unrelated = await autoPrice(['+70 to maximum Mana', '+12 to Strength']);
  assert.deepEqual([unrelated.band.fairMarketEx, unrelated.confidence.level, unrelated.comparables], [null, 'red', []]);
});

test('RC14 an item whose base the trade site does not list is priced by similar items of its class', async (t) => {
  const calls = laneATradeSite(t, [Array.from({ length: 6 }, (_, i) => laneAListing(`lanearuby${i}`, 20 + i, 'exalted', { baseType: 'Ruby Ring', instant: true }))]);
  const { band, confidence } = await laneATradeClient(t).autoPriceItem(parsePoe2Item(laneAItemText('Unlisted Ring', ['+80 to maximum Life', '+40% to Fire Resistance'])), { league: laneALeague });
  assert.deepEqual(calls.filter((call) => call.query).map(({ query }) => [query.type, query.filters.type_filters.filters.category.option]), [[undefined, 'accessory.ring']]);
  assert.ok(band.fairMarketEx >= 20 && band.fairMarketEx <= 25, String(band.fairMarketEx));
  assert.equal(confidence.level, 'amber');
});

test('RC14 an automatic price made without exchange rates is worked out again once they are known', async (t) => {
  const calls = laneATradeSite(t, [Array.from({ length: 6 }, (_, i) => laneAListing(`lanediv${i}`, 1, 'divine', { instant: true }))]);
  const client = laneATradeClient(t);
  const price = async (currencyRates) => {
    const { band, queryMeta } = await client.autoPriceItem(parsePoe2Item(laneARingText), { league: laneALeague, currencyRates });
    return [band.fairMarketEx, queryMeta.fromCache];
  };
  const rates = { exaltedConversionVerified: true, divineExaltedRate: 300, rates: [] };
  assert.deepEqual(await price(null), [null, false], 'Divine Orbs have no known value yet');
  const sent = calls.length;
  assert.deepEqual(await price(rates), [300, true], 'RC13 repeated the empty result for ten minutes');
  assert.deepEqual([await price(null), calls.length], [[300, true], sent], 'The listings are kept, so Trade is asked once');
});

test('RC14 a jewel is never searched without its base', async (t) => {
  const mods = ['12% increased Attack Speed'];
  const jewels = Array.from({ length: 6 }, (_, i) => laneAListing(`laneajewel${i}`, 5, 'exalted', { baseType: 'Emerald', mods, instant: true }));
  const calls = laneATradeSite(t, [[], jewels]);
  const client = laneATradeClient(t, { items: [{ id: 'jewel', entries: [{ type: 'Emerald' }] }] });
  const { band, queryMeta } = await client.autoPriceItem(parsePoe2Item(laneAItemText('Emerald', mods, 'Jewels')), { league: laneALeague });
  assert.deepEqual(calls.filter((call) => call.query).map(({ query }) => query.type), ['Emerald', 'Emerald']);
  assert.equal(band.fairMarketEx, 5);
  assert.match(queryMeta.rateLimitNote, /lower stat minimums\.$/);
});

// ---------------------------------------------------------------- Coach feedback

test('RC14 Build Coach feedback loses private details before it is shortened', () => {
  const build = { characterName: 'Élodie', explicitXmlCharacterName: 'Stormcaller' };
  const clean = (field, text) => normalizeCoachAppFeedback({ title: 'Fixture title', [field]: text }, null, build, ['Fixture Seller'])[field];
  for (const [field, limit] of [['title', 140], ['detail', 700], ['evidence', 500]]) {
    const key = `sk-${'a1B2'.repeat(10)}`;
    for (const secret of ['Élodie', 'Stormcaller', 'Fixture Seller', key]) {
      const text = clean(field, `${'word '.repeat(limit / 5 - 2)}${secret} end`);
      assert.ok(text.length <= limit, field);
      assert.ok(!text.includes(secret.slice(0, 4)), `${field}: ${text.slice(-40)}`);
    }
  }
  assert.equal(clean('detail', 'See C:\\Users\\First Last\\Documents\\log.txt'), 'See C:\\Users\\<USER>\\Documents\\log.txt');
});

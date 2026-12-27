const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
require('./helpers/isolated-env');

const parser = require('../hub/item-parser');
const { parsePoe2Item, evaluateItemCraftAndValue, evaluateWaystoneDanger } = parser;
const { CurrencyRatesClient, NINJA_CATEGORIES, guessNinjaCategories } = require('../hub/currency');
const { Poe2TradeClient } = require('../hub/trade');

const LEAGUE = 'Fixture League';
const SEP = '--------';
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-test-env-items-'));
process.on('exit', () => fs.rmSync(tempRoot, { recursive: true, force: true }));
const tempDir = () => fs.mkdtempSync(path.join(tempRoot, 'cache-'));
const itemText = (head, ...sections) => [head, ...sections].map((lines) => [].concat(lines).join('\n')).join(`\n${SEP}\n`);
const texts = (item) => item.mods.map((mod) => mod.text);
/** The same item as a plain Ctrl+C shows it: no headers, no roll ranges, no remarks. */
const plainCopy = (detailed) => detailed.split('\n').filter((line) => !/^\{.*\}$/.test(line) && !/^\([A-Z]/.test(line))
  .map((line) => line.replace(/(\d)\([^)]*\)/g, '$1').replace(' — Unscalable Value', '')).join('\n');

// ---------------------------------------------------------------- Property blocks

const GLOVES = itemText(['Item Class: Gloves', 'Rarity: Rare', 'Dread Hold', 'Vaal Gloves'],
  ['Quality: +20% (augmented)', 'Evasion Rating: 310 (augmented)', 'Runic Ward: 64 (augmented)'],
  'Requires: Level 65, 98 Dex', 'Sockets: S S', 'Item Level: 81', '36% increased Evasion Rating (rune)',
  ['{ Prefix Modifier "Virile" (Tier: 3) — Life }', '+95(85-99) to maximum Life', '{ Suffix Modifier "of the Yeti" (Tier: 3) — Elemental, Cold, Resistance }',
    '+41(36-41)% to Cold Resistance', '{ Suffix Modifier "of the Storm" (Tier: 3) — Elemental, Lightning, Resistance }', '+38(36-40)% to Lightning Resistance']);
const RING = itemText(['Item Class: Rings', 'Rarity: Rare', 'Doom Loop', 'Sapphire Ring'], 'Quality (Lightning Modifiers): +20% (augmented)',
  'Requires: Level 40', 'Item Level: 80', ['{ Implicit Modifier — Elemental, Cold, Resistance }', '+25(20-30)% to Cold Resistance (implicit)'],
  ['{ Prefix Modifier "Virile" (Tier: 3) — Life }', '+95(85-99) to maximum Life', '{ Prefix Modifier "Magpie\'s" (Tier: 2) }', '20(18-21)% increased Rarity of Items found',
    '{ Suffix Modifier "of the Yeti" (Tier: 3) }', '+41(36-41)% to Cold Resistance', '{ Suffix Modifier "of the Storm" (Tier: 3) }', '+38(36-40)% to Lightning Resistance']);
const JEWEL = itemText(['Item Class: Jewels', 'Rarity: Rare', 'Blight Spark', 'Time-Lost Ruby'], ['Limited to: 1', 'Radius: Medium'], 'Item Level: 80',
  ['{ Prefix Modifier "Armoured" }', 'Notable Passive Skills in Radius also grant 5(4-7)% increased Armour', '{ Suffix Modifier "of Flames" }', 'Small Passive Skills in Radius also grant 2(1-2)% increased Fire Damage'],
  'Place into an allocated Jewel Socket on the Passive Skill Tree. Right click to remove from the Socket.');

test('RC16 Runic Ward, catalyst quality and jewel properties are properties in both copy forms', () => {
  for (const [name, copy] of [['detailed', (text) => text], ['plain', plainCopy]]) {
    const gloves = parsePoe2Item(copy(GLOVES));
    assert.deepEqual([gloves.quality, gloves.evasion, gloves.ward, gloves.itemLevel, gloves.runeSockets], [20, 310, 64, 81, 2], name);
    assert.deepEqual(texts(gloves), ['36% increased Evasion Rating', '+95 to maximum Life', '+41% to Cold Resistance', '+38% to Lightning Resistance'], name);
    assert.equal(evaluateItemCraftAndValue(gloves).craftHint.openSlots, 3, name);
    const ring = parsePoe2Item(copy(RING));
    assert.equal(ring.quality, 20, name);
    assert.deepEqual(ring.mods.map((mod) => mod.type), ['implicit', 'explicit', 'explicit', 'explicit', 'explicit'], name);
    const jewel = parsePoe2Item(copy(JEWEL));
    assert.deepEqual(texts(jewel), ['Notable Passive Skills in Radius also grant 5% increased Armour', 'Small Passive Skills in Radius also grant 2% increased Fire Damage'], name);
    assert.equal(evaluateItemCraftAndValue(jewel).craftHint.openSlots, 2, name);
  }
});

test('RC16 a property the app does not know yet hides no other property and is no modifier', () => {
  const item = parsePoe2Item(GLOVES.replace('Runic Ward: 64 (augmented)', 'Moonlight: 12% (augmented)\nShines in the dark'));
  assert.deepEqual([item.quality, item.evasion, item.mods.length], [20, 310, 4]);
});

const FLASK = itemText(['Item Class: Life Flasks', 'Rarity: Magic', 'Potent Ultimate Life Flask of the Foliage'],
  ['Quality: +20% (augmented)', 'Recovers 1104 (augmented) Life over 3 Seconds', 'Consumes 10 of 75 Charges on use', 'Currently has 75 Charges'],
  'Requires: Level 60', 'Item Level: 79',
  ['{ Prefix Modifier "Potent" (Tier: 1) — Life }', '60(56-60)% increased Amount Recovered', '{ Suffix Modifier "of the Foliage" (Tier: 2) }', '25(20-25)% increased Charges gained'],
  'Right click to drink. Can only hold charges while in belt. Refill at Wells or by killing monsters.');
const charmText = (base, effect, trigger) => itemText(['Item Class: Charms', 'Rarity: Magic', `Sprouting ${base} of the Bountiful`],
  ['Quality: +14% (augmented)', 'Lasts 3.40 (augmented) Seconds', 'Consumes 20 of 60 (augmented) Charges on use', 'Currently has 0 Charges', effect],
  'Requires: Level 37', 'Item Level: 80', ['{ Implicit Modifier }', `${trigger} (implicit) — Unscalable Value`],
  ['{ Prefix Modifier "Sprouting" (Tier: 5) — Charm, Life }', 'Recover 106(96-130) Life when Used', '{ Suffix Modifier "of the Bountiful" (Tier: 3) }', '51(47-54)% increased Charges'],
  'Used automatically when condition is met. Can only hold charges while in belt. Refill at Wells or by killing monsters.');

test('RC16 flasks and charms keep their properties, and the built-in charm effect is no modifier', () => {
  const charms = [
    ['Ruby Charm', '+25% to Fire Resistance', 'Used when you take Fire damage from a Hit'],
    ['Sapphire Charm', '+25% to Cold Resistance', 'Used when you take Cold damage from a Hit'],
    ['Topaz Charm', '+25% to Lightning Resistance', 'Used when you take Lightning damage from a Hit'],
    ['Amethyst Charm', '+18% to Chaos Resistance', 'Used when you take Chaos damage from a Hit'],
    ['Golden Charm', '15% increased Rarity of Items found', 'Used when you kill a Rare or Unique enemy'],
    ['Silver Charm', 'Your speed is unaffected by Slows', 'Used when you are affected by a Slow'],
  ];
  for (const copy of [(text) => text, plainCopy]) {
    const flask = parsePoe2Item(copy(FLASK));
    assert.deepEqual([flask.quality, flask.itemLevel, texts(flask)], [20, 79, ['60% increased Amount Recovered', '25% increased Charges gained']]);
    for (const [base, effect, trigger] of charms) {
      const charm = parsePoe2Item(copy(charmText(base, effect, trigger)));
      assert.deepEqual([charm.quality, texts(charm)], [14, [trigger, 'Recover 106 Life when Used', '51% increased Charges']], base);
      assert.equal(charm.mods[0].type, 'implicit');
    }
  }
});

test('RC16 gems and currency have a description, not modifiers', () => {
  const gem = parsePoe2Item(itemText(['Rarity: Gem', 'Mirage Archer'], ['Buff, Persistent, Trigger, Duration, Meta', 'Level: 14', 'Reservation: 60 Spirit', 'Quality: +12% (augmented)'],
    ['Requires: Level 58, 103 Dex', 'Requires: Spear, Bow, Crossbow'], 'Sockets: G G G G', 'While active, dodge rolling will create a Mirage.', ['Mirages deal 30% less Damage', 'Socketed Skills cannot consume Charges'], 'Corrupted'));
  assert.deepEqual([gem.gemLevel, gem.quality, gem.corrupted, gem.mods], [14, 12, true, []]);
  const rune = parsePoe2Item(itemText(['Item Class: Augment', 'Rarity: Currency', 'Iron Rune'], 'Stack Size: 3/10', ['Martial Weapon: 16% increased Physical Damage', 'Armour: 16% increased Armour, Evasion and Energy Shield']));
  assert.deepEqual([rune.stackSize, rune.armour, rune.mods], ['3/10', null, []]);
});

// ---------------------------------------------------------------- Status lines

test('RC16 "Unidentified (Tier N)" and "Twice Corrupted" are read like their plain forms', () => {
  const unidentified = parsePoe2Item(itemText(['Item Class: Wands', 'Rarity: Rare', 'Superior Volatile Wand'], 'Quality: +9% (augmented)', 'Requires: 113 Intelligence', 'Item Level: 69', 'Grants Skill: Level 15 Volatile Dead', 'Unidentified (Tier 4)'));
  assert.deepEqual([unidentified.unidentified, unidentified.baseType, texts(unidentified)], [true, 'Volatile Wand', ['Grants Skill: Level 15 Volatile Dead']]);
  assert.equal(evaluateItemCraftAndValue(unidentified).craftHint, null);

  for (const [status, label] of [['Twice Corrupted', 'Corrupted'], ['Unmodifiable', 'Unmodifiable'], ['Sanctified', 'Sanctified']]) {
    const item = parsePoe2Item(`${RING}\n${SEP}\n${status}`);
    assert.equal(item.mods.length, 5, status);
    const hint = evaluateItemCraftAndValue(item).craftHint;
    assert.deepEqual([hint.openSlots, hint.summary.startsWith(label)], [0, true], status);
  }
  assert.equal(parsePoe2Item(`${RING}\n${SEP}\nTwice Corrupted`).corrupted, true);
});

test('RC16 a corrupted jewel keeps "Corrupted Blood cannot be inflicted on you"', () => {
  for (const tag of ['', ' (enchant)', ' (implicit)']) {
    const jewel = parsePoe2Item(itemText(['Item Class: Jewels', 'Rarity: Rare', 'Blight Spark', 'Ruby'], 'Item Level: 80', `Corrupted Blood cannot be inflicted on you${tag}`,
      ['12% increased Armour', '8% increased Fire Damage'], 'Corrupted'));
    assert.deepEqual([jewel.corrupted, texts(jewel)], [true, ['Corrupted Blood cannot be inflicted on you', '12% increased Armour', '8% increased Fire Damage']]);
  }
});

test('RC16 the story of a unique item is no modifier, whatever stands below it', () => {
  const story = ['"A man\'s soul rules from a cavern of bone,', 'learns and judges through flesh-born windows."', '- Lavianga, c. 399 IC'];
  const mods = ['+50(40-60) to maximum Life', 'When you kill a Rare monster, you gain its Modifiers for 60 seconds'];
  const detailed = itemText(['Item Class: Belts', 'Rarity: Unique', 'Headhunter', 'Heavy Belt'], 'Requires: Level 44', 'Item Level: 80',
    ['{ Implicit Modifier }', '+31(20-30) to Strength (implicit)'], ['{ Unique Modifier — Life }', mods[0], '{ Unique Modifier }', mods[1]], story);
  for (const copy of [detailed, plainCopy(detailed)]) {
    for (const tail of ['', `\n${SEP}\nCorrupted`, `\n${SEP}\nNote: ~b/o 5 divine`, `\n${SEP}\nPlace into an allocated Jewel Socket on the Passive Skill Tree.`]) {
      assert.deepEqual(texts(parsePoe2Item(copy + tail)), ['+31 to Strength', '+50 to maximum Life', mods[1]]);
    }
  }
  // A unique whose modifiers have no number keeps them.
  const helmet = itemText(['Item Class: Helmets', 'Rarity: Unique', 'Fixture Mask', 'Face Mask'], 'Evasion Rating: 63', 'Item Level: 82', ['Blood Magic', 'Cannot Leech Energy Shield'], ['His identity remains lost', 'but his power does not']);
  assert.deepEqual(texts(parsePoe2Item(helmet)), ['Blood Magic', 'Cannot Leech Energy Shield']);
  // Other items have no story, so nothing of them is taken for one.
  const charm = itemText(['Item Class: Charms', 'Rarity: Magic', 'Stone Charm of the Owl'], 'Item Level: 80', 'Used when you become Stunned', 'Possessed by Spirit Of The Owl');
  assert.deepEqual(texts(parsePoe2Item(charm)), ['Used when you become Stunned', 'Possessed by Spirit Of The Owl']);
});

// ---------------------------------------------------------------- Modifier lines

function tradeClient(t, entries) {
  t.mock.method(globalThis, 'fetch', async (url) => new Response(JSON.stringify({ result: /\/stats$/.test(String(url)) ? [{ id: 'explicit', entries }] : [] }), { status: 200, headers: { 'content-type': 'application/json' } }));
  return new Poe2TradeClient(tempDir());
}

test('RC16 remarks of the detailed copy do not keep a modifier from its Trade filter', async (t) => {
  const client = tradeClient(t, [
    { id: 'explicit.stat_1', text: 'Area has patches of Shocked Ground', type: 'explicit' },
    { id: 'explicit.stat_2', text: '# to Level of all Projectile Skills', type: 'explicit' },
    { id: 'explicit.stat_3', text: 'Legacy of Gold', type: 'explicit' },
    { id: 'explicit.stat_4', text: 'Leeches #% of Physical Damage as Life', type: 'explicit' },
  ]);
  const item = parsePoe2Item(itemText(['Item Class: Rings', 'Rarity: Rare', 'Doom Loop', 'Gold Ring'], 'Item Level: 81', [
    '{ Prefix Modifier "A" (Tier: 1) }', 'Area has patches of Shocked Ground — Unscalable Value',
    '{ Prefix Modifier "B" (Tier: 1) }', '+7(7) to Level of all Projectile Skills',
    '{ Suffix Modifier "C" (Tier: 1) }', 'Legacy of Gold(...) — Unscalable Value',
    '{ Suffix Modifier "D" (Tier: 1) }', 'Leeches 6(5-6.9)% of Physical Damage as Life',
    '(Leeched Life is recovered over time. Multiple Leeches can occur simultaneously,', 'up to a maximum rate of 20% of maximum Life per second)',
  ]));
  const { mods } = await client.matchItemMods(item);
  assert.deepEqual(mods.map((mod) => mod.tradeStatId), ['explicit.stat_1', 'explicit.stat_2', 'explicit.stat_3', 'explicit.stat_4']);
  assert.equal(mods[1].value, 7);
});

test('RC16 the suggested minimum of a small roll does not exclude the roll itself', () => {
  const minimum = (line) => parsePoe2Item(itemText(['Item Class: Belts', 'Rarity: Rare', 'Corpse Snare', 'Ornate Belt'], 'Item Level: 80', line)).mods[0].suggestedMin;
  assert.equal(minimum('Flasks gain 0.62 charges per Second'), 0.49);
  assert.equal(minimum('+0.7% to Critical Hit Chance'), 0.56);
  for (const line of ['+1 to Level of all Skills', '+100 to maximum Life', '12.5% increased Attack Speed']) {
    assert.equal(minimum(line), Math.max(1, Math.floor(Number(line.match(/[\d.]+/)[0]) * 0.8)), line);
  }
});

test('RC16 Targes are shields', () => {
  for (const [cls, type] of [['Targes', 'targe'], ['Targe', 'targe'], ['Shields', 'shield'], ['Tower Shields', 'towershield'], ['Crest Shields', 'crestshield'], ['Bucklers', 'buckler']])
    assert.equal(parser.equipmentCategory(cls), 'armour.' + type, cls);
  assert.equal(parser.equipmentCategory('Shields', 'Fixture Tower Shield'), 'armour.towershield');
  assert.deepEqual(guessNinjaCategories('Fixture Frame', 'Targes', 'Unique'), ['UniqueArmours']);
  assert.deepEqual(guessNinjaCategories('Doom Ward', 'Targes', 'Rare'), []);
});

// ---------------------------------------------------------------- Craft Check

const CUIRASS = itemText(['Item Class: Body Armours', 'Rarity: Rare', 'Hate Pelt', 'Soldier Cuirass'], ['Quality: +20% (augmented)', 'Armour: 3075 (augmented)'], 'Item Level: 80', [
  '{ Prefix Modifier "Impenetrable" (Tier: 1) — Defences }', '103(101-110)% increased Armour',
  '{ Prefix Modifier "Hardened" (Tier: 1) — Defences }', '+70(70-86) to Armour', '41(39-42)% increased Armour',
  '{ Suffix Modifier "of the Titan" (Tier: 1) — Attribute }', '+32(31-33) to Strength',
  '{ Suffix Modifier "of Allaying" (Tier: 3) }', '48(50-46)% reduced Duration of Bleeding on You',
  '{ Suffix Modifier "of the Essence" (Tier: 1) }', 'Hits against you have 44(40-50)% reduced Critical Damage Bonus']);

test('RC16 Craft Check never calls an item full because one modifier shows as two lines', () => {
  const detailed = evaluateItemCraftAndValue(parsePoe2Item(CUIRASS)).craftHint;
  assert.deepEqual([detailed.exact, detailed.explicitCount, detailed.openSlots, detailed.tone], [true, 5, 1, 'craftable']);
  assert.match(detailed.summary, /5\/6 Mods \(2\/3P · 3\/3S\) · 1 Open Craft Slot/);
  const plain = evaluateItemCraftAndValue(parsePoe2Item(plainCopy(CUIRASS))).craftHint;
  assert.equal(plain.exact, false);
  assert.doesNotMatch(plain.summary, /Full Mods|\d\/6/);
  assert.match(plain.summary, /^6 modifier lines · may be full, or still have an open slot/);
  // With fewer lines than slots there is room, but the number stays an estimate.
  const ring = evaluateItemCraftAndValue(parsePoe2Item(plainCopy(RING))).craftHint;
  assert.match(ring.summary, /^4 modifier lines · about 2 of 6 craft slots open/);
});

test('RC16 Craft Check follows changed modifier limits and gives no slots for items without known limits', () => {
  const crafted = parsePoe2Item(CUIRASS.replace('+32(31-33) to Strength', '+1 Prefix Modifier allowed\n-1 Suffix Modifier allowed'));
  const hint = evaluateItemCraftAndValue(crafted).craftHint;
  assert.match(hint.summary, /\(2\/4P · 3\/2S\)/);
  const tablet = parsePoe2Item(itemText(['Item Class: Tablet', 'Rarity: Rare', 'Planar Challenge', 'Delirium Precursor Tablet'], 'Item Level: 84', ['Adds a Mirror of Delirium to a Map (implicit)', '17 uses remaining (implicit)'], ['7% increased Pack Size in Map'],
    'Can be used in a personal Map Device to add modifiers to a Map.'));
  assert.equal(tablet.mods.length, 3);
  assert.equal(evaluateItemCraftAndValue(tablet).craftHint, null);
});

// ---------------------------------------------------------------- Waystones

const waystoneText = (mods, { status = [], rarity = 'Rare', name = ['Twisted Vector', 'Waystone (Tier 14)'] } = {}) => itemText(['Item Class: Waystones', `Rarity: ${rarity}`, ...name],
  ['Monster Level: 78', 'Revives Available: 2 (augmented)', 'Item Rarity: +52% (augmented)', 'Pack Size: +9% (augmented)', 'Magic Monsters: +30% (augmented)', 'Rare Monsters: +71% (augmented)', 'Monster Rarity: +23% (augmented)', 'Monster Effectiveness: +26% (augmented)', 'Waystone Drop Chance: +95% (augmented)'],
  'Item Level: 82', ...(mods.length ? [mods] : []), ...status.slice(0, 1), 'Can be used in a Map Device, allowing you to enter a Map. Waystones can only be used once.', ...status.slice(1));
const HARMLESS = ['{ Prefix Modifier "Tough" (Tier: 1) }', '20(20-25)% more Monster Life'];

test('RC16 the property block of a real waystone is read and is no list of modifiers', () => {
  const waystone = parsePoe2Item(waystoneText(HARMLESS));
  assert.deepEqual([waystone.waystoneTier, waystone.waystoneDropChance, waystone.mapRarity, waystone.mapPackSize, texts(waystone)], [14, 95, 52, 9, ['20% more Monster Life']]);
});

test('RC16 an unidentified waystone is unknown, never safe', () => {
  const rules = ['penetr'];
  const base = { name: ['Waystone (Tier 14)'] };
  for (const status of ['Unidentified', 'Unidentified (Tier 3)']) {
    const result = evaluateWaystoneDanger(parsePoe2Item(waystoneText([], { ...base, status: [status] })), rules);
    assert.deepEqual([result.isWaystone, result.unknown, result.dangerous, result.matches], [true, true, false, []], status);
  }
  // Modifiers that could not be read are not safe either.
  assert.equal(evaluateWaystoneDanger(parsePoe2Item(waystoneText([])), rules).unknown, true);
  // What is certain is still said, and a waystone that was read completely is not "unknown".
  const corrupted = evaluateWaystoneDanger(parsePoe2Item(waystoneText([], { ...base, status: ['Unidentified', 'Corrupted'] })), ['corrupted']);
  assert.deepEqual([corrupted.dangerous, corrupted.unknown], [true, undefined]);
  for (const text of [waystoneText(HARMLESS), waystoneText([], { rarity: 'Normal', ...base })]) {
    const result = evaluateWaystoneDanger(parsePoe2Item(text), rules);
    assert.deepEqual([result.dangerous, result.unknown], [false, undefined]);
  }
});

test('RC16 danger rules also see the property lines of a waystone', () => {
  const waystone = parsePoe2Item(waystoneText([...HARMLESS, '{ Suffix Modifier "of Shocking" (Tier: 1) }', 'Area has patches of Shocked Ground — Unscalable Value'], { status: ['Corrupted'] }));
  const { matches, dangerous } = evaluateWaystoneDanger(waystone, ['corrupted', 'shocked g', 'revives available: 2']);
  assert.equal(dangerous, true);
  assert.deepEqual(matches, [
    { modIndex: 1, modText: 'Area has patches of Shocked Ground', matchedRule: 'shocked g' },
    { modIndex: null, modText: 'Corrupted', matchedRule: 'corrupted' },
    { modIndex: null, modText: 'Revives Available: 2 (augmented)', matchedRule: 'revives available: 2' },
  ].sort((a, b) => Number(a.modIndex === null) - Number(b.modIndex === null)));
  assert.equal(evaluateWaystoneDanger(parsePoe2Item(waystoneText(HARMLESS)), ['corrupted']).dangerous, false);
});

test('RC16 danger rules beyond the limit are reported, not dropped', () => {
  const rules = Array.from({ length: 61 }, (_, i) => (i < 60 ? `nothing ${i}` : 'monster life'));
  assert.deepEqual(evaluateWaystoneDanger(parsePoe2Item(waystoneText(HARMLESS)), rules).invalidRules, ['monster life']);
});

test('RC16 the regex catalogue and the built-in rules match the wording of the game', () => {
  const page = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../overlay/renderer/regex-catalog.js'), 'utf8'), page);
  const options = page.window.POE2_REGEX_CATALOG.flatMap((group) => group.subgroups).flatMap((group) => group.options);
  for (const { token } of options) assert.deepEqual(evaluateWaystoneDanger(parsePoe2Item(waystoneText(HARMLESS)), [token]).invalidRules, [], token);
  const finds = (label, line) => new RegExp(options.find((option) => option.label.includes(label)).token, 'i').test(line);
  for (const line of ['Area has patches of Ignited Ground', 'Area has patches of Burning Ground']) {
    assert.ok(finds('Burning Ground', line), line);
    assert.ok(evaluateWaystoneDanger(parsePoe2Item(waystoneText([line]))).dangerous, line);
  }
  for (const line of ['Monsters inflict 40% increased Flammability Magnitude', 'Monsters have 40% increased Freeze Buildup', 'Monsters have 40% increased Shock Chance', 'Monsters have 71% increased Ailment Threshold']) {
    assert.ok(finds('Shock Chance', line), line);
  }
  assert.equal(finds('Shock Chance', 'Monsters have 71% increased Stun Threshold'), false);
  assert.ok(finds('High Item Rarity', 'Item Rarity: +52% (augmented)'));
  for (const line of ['Monsters deal 17% of Damage as Extra Chaos', 'Monsters have 232% increased Critical Hit Chance', '-12% maximum Player Resistances']) {
    assert.ok(evaluateWaystoneDanger(parsePoe2Item(waystoneText([line]))).dangerous, line);
  }
});

// ---------------------------------------------------------------- Client language

test('RC16 an item from a client in another language is recognised, and nothing else is', () => {
  const looksForeign = parser.looksLikeNonEnglishItem;
  const languages = {
    de: ['Gegenstandsklasse: Ringe', 'Seltenheit: Selten'], fr: ["Classe d'objet: Bagues", 'Rareté: Rare'], es: ['Clase de objeto: Anillos', 'Rareza: Raro'],
    pt: ['Classe do Item: Anéis', 'Raridade: Raro'], ru: ['Класс предмета: Кольца', 'Редкость: Редкий'], ko: ['아이템 종류: 반지', '아이템 희귀도: 희귀'],
    ja: ['アイテムクラス: 指輪', 'レアリティ: レア'], zh: ['物品種類: 戒指', '稀有度: 稀有'], th: ['ชนิดไอเทม: แหวน', 'ความหายาก: แรร์'],
  };
  for (const [language, [itemClass, rarity]] of Object.entries(languages)) {
    const rest = ['X Y', SEP, '80', SEP, '+80'];
    assert.equal(looksForeign([itemClass, rarity, ...rest].join('\r\n')), true, language);
    assert.equal(looksForeign([rarity, ...rest].join('\n')), true, `${language}, without an item class`);
    assert.equal(looksForeign([itemClass, rarity].join('\n')), false, `${language}: a mere mention is no item`);
    assert.equal(looksForeign(`${rarity.split(':')[0]} ist egal\n${SEP}\nabc`), false, `${language}: chat`);
  }
  assert.equal(looksForeign('\u200bRareté\u00a0: Rare\nAnneau\n--------\nx'), true);
  for (const text of [RING, GLOVES, FLASK, waystoneText(HARMLESS), 'Rarity: Gem\nFireball\n--------\nLevel: 3', '', '--------\n--------', 'wtb divine: 100 ex\n--------\nthanks',
    'title: Notizen\nautor: Hero\n--------\nEinkaufen: Milch', '| a: b |\n--------\n', 'const a = { b: 1 };\n--------\n', '# Seltenheit\n--------\nText', null, undefined, 42, {}]) {
    assert.equal(looksForeign(text), false, String(text).slice(0, 40));
  }
});

// ---------------------------------------------------------------- Official exchange and opt-in price feeds
const {historyBody,isOfficialExchangeRequest}=require('./helpers/fake-internet');
const market=(rate,others=[])=>Response.json(historyBody(LEAGUE,[['divine','exalted',1,rate],...others]));
function exchangeClient(answer,options={}){
  const requests=[];
  const client=new CurrencyRatesClient(tempDir(),{...options,fetchImpl:async(url,init)=>{
    assert.equal(isOfficialExchangeRequest(url,init),true);
    requests.push({hour:Number(url.split('/').at(-1)),signal:init.signal});
    return answer(init,requests.length);
  }});
  return {client,requests};
}
const rateOf=async(client,options)=>(await client.getCategory(LEAGUE,'Currency',options)).divineExaltedRate;

test('RC16 a late prior-hour exchange response must not replace a new finished hour',async()=>{
  let clock=Date.UTC(2025,11,1,12,0,0), releaseOld, started;
  const waiting=new Promise(resolve=>{started=resolve;});
  const {client,requests}=exchangeClient((_init,count)=>count===1?new Promise(resolve=>{
    releaseOld=()=>resolve(market(110));started();
  }):market(120),{now:()=>clock});
  const old=rateOf(client,{forceRefresh:true});
  await waiting;
  clock+=3600000;
  assert.equal(await rateOf(client,{forceRefresh:true}),120);
  releaseOld();
  assert.equal(await old,120);
  assert.equal(await rateOf(client),120);
  assert.equal(requests[1].hour-requests[0].hour,3600);
});
test('RC16 official exchange header and body stalls end as unavailable and abort the request',async()=>{
  const options={answerTimeoutMs:40,downloadTimeoutMs:40};
  const silent=exchangeClient(()=>new Promise(()=>{}),options);
  assert.equal((await silent.client.getCategory(LEAGUE,'Currency')).unavailable,true);
  assert.equal(silent.requests[0].signal.aborted,true);
  assert.equal((await silent.client.searchAll(LEAGUE,'chaos')).unavailable,true);
  const body=exchangeClient(()=>({ok:true,json:()=>new Promise(()=>{})}),options);
  assert.equal((await body.client.getCategory(LEAGUE,'Currency')).unavailable,true);
  assert.equal(body.requests[0].signal.aborted,true);
});
test('RC16 a prior-hour price does not reprice an item in the latest hour',async()=>{
  let clock=Date.UTC(2025,11,1,12,0,0);
  const {client}=exchangeClient((_init,n)=>n===1?market(150,[['chaos','exalted',1,10]])
    :Response.json(historyBody(LEAGUE,[['chaos','exalted',1,20]])),{now:()=>clock});
  const first=await client.lookupItem(LEAGUE,'Chaos Orb','Stackable Currency',null,'Currency');
  assert.equal(first.exaltedValue,10);
  assert.equal(first.divineExaltedRate,150);
  clock+=3600000;
  const latest=await client.lookupItem(LEAGUE,'Chaos Orb','Stackable Currency',null,'Currency');
  assert.equal(latest.exaltedValue,20);
  assert.equal(latest.divineExaltedRate,null);
  assert.equal(latest.divineValue,null);
});
test('RC16 prices work without a writable cache and a missing hour is not cached',async(t)=>{
  t.mock.method(fs,'renameSync',()=>{throw Object.assign(new Error('disk full'),{code:'ENOSPC'});});
  let clock=Date.UTC(2025,11,1,12,15);
  const {client,requests}=exchangeClient((_init,n)=>n===1?new Response(null,{status:404}):market(160,[['chaos','exalted',1,10]]),{now:()=>clock});
  assert.equal((await client.getCategory(LEAGUE)).unavailable,true);
  clock+=59_999;
  assert.equal((await client.getCategory(LEAGUE)).unavailable,true);
  assert.equal(requests.length,1);
  clock+=1;
  assert.equal(await rateOf(client),160);
  assert.equal(await rateOf(client),160);
  assert.ok((await client.getSearchIndex(LEAGUE)).Currency.some(row=>row.name==='Chaos Orb'));
  assert.equal(requests.length,2);
});
test('RC16 unavailable quotes, no match and manual-only equipment stay distinct',async()=>{
  const down=exchangeClient(()=>{throw Error('unavailable');}).client;
  const up=exchangeClient(()=>market(150,[['chaos','exalted',1,10]])).client;
  assert.equal((await down.searchAll(LEAGUE,'chaos')).unavailable,true);
  assert.equal((await down.lookupItem(LEAGUE,'Chaos Orb','Stackable Currency',null,'Currency')).unavailable,true);
  assert.equal(await up.lookupItem(LEAGUE,'Mystery Orb','Stackable Currency',null,'Currency'),null);
  assert.equal((await up.getCategory(LEAGUE,'UniqueAccessories')).source,'manual-trade-site');
  assert.equal((await up.lookupItem(LEAGUE,'Chaos Orb','Stackable Currency',null,'Currency')).exaltedValue,10);
});
test('RC16 an opt-in feed can search exact base types and variants that the exchange does not price',async()=>{
  const client=new CurrencyRatesClient(tempDir(),{configuredPriceFeed:async({category})=>({
    pricePrimaryCurrency:'exalted',exaltedConversionVerified:true,rates:category==='UniqueArmours'?
      [{name:'Fixture Toe',baseType:'Trimmed Greaves',variant:'Runeforged',primaryValue:200}]:[],
  }),fetchImpl:()=>{throw Error('unexpected direct network lookup');}});
  for(const query of ['fixture toe','trimmed greaves','greaves','runeforged']){
    const {rates}=await client.searchAll(LEAGUE,query);
    assert.deepEqual(rates.map(row=>row.name),['Fixture Toe']);
  }
});
test('RC16 configured search shows only a verified Divine rate and does not need a separate fetch', async () => {
  const requests = [];
  let verified = false;
  const client = new CurrencyRatesClient(tempDir(), {
    configuredPriceFeed: async ({league, category, forceRefresh}) => {
      requests.push({league, category, forceRefresh});
      return {
        pricePrimaryCurrency:'exalted',
        exaltedConversionVerified:verified,
        divineExaltedRate:120,
        rates: category === 'UniqueArmours' ? [{ name:'Fixture Toe', primaryValue:240 }] : [],
      };
    },
    fetchImpl: () => { throw new Error('Search must not ask another service for a configured quote'); },
  });
  const unverified = await client.searchAll(LEAGUE, 'fixture toe');
  assert.equal(unverified.divineExaltedRate, null);
  assert.equal(unverified.rates[0].exaltedValue, null);
  requests.length = 0;
  verified = true;
  const refreshed = await client.searchAll(LEAGUE, 'fixture toe', { forceRefresh:true });
  assert.equal(refreshed.divineExaltedRate, 120);
  assert.equal(refreshed.rates[0].exaltedValue, 240);
  assert.equal(requests.filter(row => row.category === 'Currency').length, 1);
  assert.ok(requests.every(row => row.league === LEAGUE && row.forceRefresh));
});

test('RC16 all sampled Abyssal bones retain their own exchange prices',async()=>{
  const bones=['Gnawed Rib','Preserved Rib','Ancient Rib','Preserved Cranium','Preserved Vertebrae','Gnawed Collarbone','Ancient Jawbone','Altered Collarbone'];
  const {client}=exchangeClient(()=>market(150,bones.map(name=>[name.toLowerCase().replace(/ /g,'-'),'exalted',1,3])));
  for(const name of bones)assert.equal((await client.lookupItem(LEAGUE,name,'Stackable Currency',null,'Currency'))?.exaltedValue,3,name);
  assert.ok(!guessNinjaCategories('Crib Scroll','Stackable Currency','Currency').includes('Abyss'));
});
test('RC16 finished-hour data never supplies another league’s quote',async()=>{
  const {client,requests}=exchangeClient(()=>market(150));
  assert.equal(await rateOf(client),150);
  const page=await client.getCategory('HC Rise of Fixtures','Currency');
  assert.deepEqual([page.league,page.rates,page.divineExaltedRate],['HC Rise of Fixtures',[],null]);
  assert.equal(requests.length,1,'the completed hour is shared, not another league’s quote');
  assert.match(page.browseUrl,/pathofexile\.com\/trade2\/search\/poe2\//);
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const dns = require('node:dns');
const zlib = require('node:zlib');
require('./helpers/isolated-env');

const parser = require('../hub/pob-parser');
const { analyzeBuild, fitPlanToBudget, parseBudgetToTradeCap, parsePobXml, summarizeBuildForAi } = parser;

const esc = (text) => String(text).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const attrs = (values) => Object.entries(values).map(([key, value]) => ` ${key}="${esc(value)}"`).join('');
const gemXml = (gem) => {
  const { name, support = false, ...more } = typeof gem === 'string' ? { name: gem } : gem;
  const id = name.replace(/\W/g, '');
  return `<Gem${attrs({ nameSpec: name, skillId: support ? `Support${id}Player` : `${id}Player`, gemId: `Metadata/Items/Gems/${support ? 'SupportGem' : 'SkillGem'}${id}`, level: 10, quality: 0, enabled: true, ...more })}/>`;
};
const support = (name, more = {}) => ({ name, support: true, ...more });
const skillXml = ({ gems, ...more }) => `<Skill${attrs({ enabled: true, mainActiveSkill: 1, ...more })}>${gems.map(gemXml).join('')}</Skill>`;

/** A PoB2 build file. `items` maps a slot to the text of the item in it, `jewels` a tree node to one. */
function buildXml({ root = 'PathOfBuilding2', level = 80, main = 1, build = {}, stats = {}, minion = {}, treeVersion = '1_0', nodes = [], jewels = {}, skills = [{ gems: ['Spark'] }], items = {}, set = {}, config = '' } = {}) {
  const texts = [...Object.values(items), ...Object.values(jewels)];
  const slotRows = Object.keys(items).map((name, i) => `<Slot${attrs({ name, itemId: i + 1 })}/>`).join('');
  const socketRows = Object.keys(jewels).map((nodeId, i) => `<Socket${attrs({ nodeId, itemId: Object.keys(items).length + i + 1 })}/>`).join('');
  const statRows = (tag, rows) => Object.entries(rows).map(([stat, value]) => `<${tag}${attrs({ stat, value })}/>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<${root}>
<Build${attrs({ level, className: 'Sorceress', ascendClassName: 'Stormweaver', mainSocketGroup: main, ...build })}>${statRows('PlayerStat', stats)}${statRows('MinionStat', minion)}</Build>
<Tree activeSpec="1"><Spec${attrs({ treeVersion, nodes: nodes.join(',') })}><Sockets>${socketRows}</Sockets></Spec></Tree>
<Skills activeSkillSet="1"><SkillSet id="1">${skills.map(skillXml).join('')}</SkillSet></Skills>
<Items activeItemSet="1">${texts.map((text, i) => `<Item id="${i + 1}">\n${esc(text)}\n</Item>`).join('')}<ItemSet${attrs({ id: 1, ...set })}>${slotRows}</ItemSet></Items>
<Config activeConfigSet="1"><ConfigSet id="1">${config}</ConfigSet></Config>
</${root}>`;
}
const readBuild = (options) => parsePobXml(buildXml(options), { characterNameHint: 'Mage' });
const rare = (base, ...mods) => ['Rarity: RARE', 'Storm Song', base, 'Item Level: 80', `Implicits: 0`, ...mods].join('\n');
const unique = (name, base, ...mods) => ['Rarity: UNIQUE', name, base, 'Item Level: 80', 'Implicits: 0', ...mods].join('\n');

const planOf = (costs, { key = 'B', option = {}, others = {}, plan = {} } = {}) => ({
  recommendedOption: key,
  recommendedReason: 'Best pick.',
  summary: 'A plan.',
  shoppingOptions: {
    [key]: { title: 'Upgrade', why: 'Good.', ...option, items: costs.map((cost, i) => ({ slot: `Slot ${i + 1}`, title: `Item ${i + 1}`, estimatedCost: cost })) },
    ...others,
  },
  ...plan,
});
/** Runs a plan through the budget step. `rate` is what a Divine Orb costs in Exalted Orbs, or null when nobody knows. */
function fitted(plan, budget, rate = 300) {
  const rates = rate ? { exalted: 1, divine: rate } : null;
  const limits = fitPlanToBudget(plan, { budgetCap: parseBudgetToTradeCap(budget, rate, rates), divineExaltedRate: rate, currencyRatesMap: rates });
  const key = Object.keys(plan.shoppingOptions)[0];
  const option = plan.shoppingOptions[key];
  return { plan, option, items: option.items, limits: option.items.map((item) => limits.get(item)) };
}

// Quest rewards

const REWARD_NODES = { a1_beira_cold: [34570], a1_king_spirit: [46213], a1_candlemass_life: [17386], a4_tattoo_shrines: [30762, 61559, 7855] };

test('RC16 with a PoB2 0.27 tree only the allocated reward nodes are collected, at every level', () => {
  for (const level of [30, 80]) {
    const nodes = [44683, ...REWARD_NODES.a1_beira_cold, ...REWARD_NODES.a1_king_spirit, ...REWARD_NODES.a1_candlemass_life];
    const buffs = readBuild({ level, build: { characterName: 'Mage' }, nodes }).pobQuestBuffs;
    assert.equal(buffs.detected, true);
    assert.deepEqual([...buffs.collectedIds].sort(), ['a1_beira_cold', 'a1_candlemass_life', 'a1_king_spirit']);
    for (const missing of ['a3_ignagduk_spirit', 'a5_blighted_spirit', 'a5_cisterns_life', 'a4_tattoo_shrines']) assert.ok(buffs.missingIds.includes(missing), missing);
  }
});

test('RC16 the three tattoo shrines count as collected only when all three nodes are allocated', () => {
  const [first, second, third] = REWARD_NODES.a4_tattoo_shrines;
  const idsWith = (nodes) => readBuild({ nodes }).pobQuestBuffs;
  assert.ok(idsWith([first, second]).missingIds.includes('a4_tattoo_shrines'));
  assert.ok(idsWith([first, second, third]).collectedIds.includes('a4_tattoo_shrines'));
});

test('RC16 a PoB2 0.27 build that says nothing about rewards leaves the ticks of the player alone', () => {
  const buffs = readBuild({ level: 90, build: { characterName: 'Mage' }, nodes: [44683, 40990], config: '<Input name="enemyIsBoss" string="Pinnacle"/>' }).pobQuestBuffs;
  assert.deepEqual([buffs.collectedIds, buffs.missingIds], [[], []]);
});

test('RC16 saved builds are read again with this parser', () => {
  assert.ok(parser.POB_PARSER_VERSION > 3);
});

// Items

test('RC16 rolled values saved as a range and a position are shown as the value the item has', () => {
  const { equipped } = readBuild({
    items: {
      Boots: rare('Vaal Greaves', '{range:0.3}+(40-59) to maximum Life', '{range:1}(20-30)% increased Movement Speed', '{range:0}(5-10)% reduced Attribute Requirements', '{range:0.5}Regenerate (1-2) Life per second', '+12% to Fire Resistance'),
      Gloves: rare('Vaal Mitts', '+(40-59) to maximum Life'),
    },
  });
  assert.deepEqual(equipped.Boots.mods, ['+46 to maximum Life', '30% increased Movement Speed', '5% reduced Attribute Requirements', 'Regenerate 1.5 Life per second', '+12% to Fire Resistance']);
  assert.deepEqual(equipped.Gloves.mods, ['+(40-59) to maximum Life'], 'without a position nobody knows the roll');
});

test('RC16 boots whose movement speed is known only as a range are not called slow', () => {
  const slow = (line) => analyzeBuild(readBuild({ items: { Boots: unique('Test Treads', 'Vaal Greaves', line) } })).bottlenecks.some((row) => /Slow Boots/.test(row.title));
  assert.equal(slow('(20-30)% increased Movement Speed'), false);
  assert.equal(slow('{range:0}(10-30)% increased Movement Speed'), true);
});

// Weapons and advice

test('RC16 the weapon type comes from the base type, for bases that do not name it too', () => {
  const typeOf = (base) => [...parser.detectEquippedWeaponProfile(readBuild({ items: { 'Weapon 1': rare(base) } })).types];
  for (const [base, type] of [['Kris Knife', 'dagger'], ['Mail Breaker', 'dagger'], ['Cinquedea', 'dagger'], ['Falchion', 'sword'], ['Plated Cutlass', 'sword'], ['Bladed Quarterstaff', 'quarterstaff'], ['Attuned Wand', 'wand']]) {
    assert.ok(typeOf(base).includes(type), `${base}: ${typeOf(base)}`);
  }
  assert.ok(!typeOf('Wrapped Quarterstaff').includes('staff'));
});

test('RC16 a bow in the second weapon set gets bow advice when the main skill needs a bow', () => {
  const items = { 'Weapon 1': rare('Attuned Wand'), 'Weapon 2': rare('Twig Focus'), 'Weapon 1 Swap': rare('Crude Bow') };
  const types = (skill) => parser.detectEquippedWeaponProfile(readBuild({ items, skills: [skill] })).types;
  assert.ok(types({ gems: ['Lightning Arrow'] }).has('bow'));
  assert.ok(!types({ gems: ['Lightning Arrow'] }).has('wand'));
  assert.ok(types({ gems: ['Spark'] }).has('wand'));
  assert.ok(types({ gems: ['Fireball'], set1: false }).has('bow'), 'a skill that is used only with the second set');
});

test('RC16 quality and rune advice fits the item', () => {
  const socketed = (base) => `${rare(base)}\nQuality: 0\nSockets: S S`;
  const issuesOf = (items, level = 80) => Object.fromEntries(analyzeBuild(readBuild({ level, items, stats: { FireResist: 75, ColdResist: 75, LightningResist: 75, Life: 2000 } })).easyCrafts.map((row) => [row.slot, row.suggestions.join(' | ')]));
  const bow = issuesOf({ 'Weapon 1': socketed('Crude Bow'), 'Weapon 2': rare('Broadhead Quiver'), Helmet: socketed('Rusted Greathelm') });
  assert.match(bow['Weapon 1'], /Whetstone/);
  assert.match(bow['Weapon 1'], /Iron Rune \(\+16% Phys\)/);
  assert.doesNotMatch(bow['Weapon 2'] || '', /[Qq]uality/, 'a quiver has no quality');
  assert.match(bow.Helmet, /Armourer's Scrap/);
  assert.match(bow.Helmet, /Body Rune \(\+60 Life\)/);
  const wand = issuesOf({ 'Weapon 1': socketed('Attuned Wand') });
  assert.match(wand['Weapon 1'], /Arcanist's Etcher/);
  assert.match(wand['Weapon 1'], /Spell Damage/);
  assert.doesNotMatch(wand['Weapon 1'], /Whetstone|Phys/);
});

test('RC16 resistance runes are advised with the values of the current game', () => {
  const advice = JSON.stringify(analyzeBuild(readBuild({ stats: { FireResist: 40, ColdResist: 75, LightningResist: 75 } })));
  assert.match(advice, /Desert Rune \(\+14% Fire Res\)/);
  assert.doesNotMatch(advice, /\+12%/);
});

test('RC16 the advice is about the skill the player picked', () => {
  const build = readBuild({ skills: [{ gems: ['Frost Wall'] }, { gems: ['Comet', support('Magnified Area')] }] });
  const skillsOf = (analysis) => JSON.stringify(analysis.gemChecks);
  assert.match(skillsOf(analyzeBuild(build, { primarySkills: ['Comet'] })), /"Comet"/);
  assert.doesNotMatch(skillsOf(analyzeBuild(build, { primarySkills: ['Comet'] })), /"Frost Wall"/);
  assert.match(skillsOf(analyzeBuild(build, { primarySkills: ['Not in this build'] })), /"Frost Wall"/);
});

// Skills and stats

test('RC16 a skill inside a totem or another skill is not listed as a support', () => {
  const [group] = readBuild({ skills: [{ gems: ['Spell Totem', 'Fireball', support('Controlled Destruction')] }] }).skills;
  assert.deepEqual(group.triggeredSkills, ['Fireball']);
  assert.deepEqual(group.supports.map((gem) => gem.name), ['Controlled Destruction']);
  assert.equal(group.displayLabel, 'Spell Totem → Fireball');
});

test('RC16 effects without a gem have a readable name', () => {
  const xml = buildXml({ skills: [{ gems: ['Spark'] }] }).replace('</SkillSet>',
    '<Skill enabled="true" label="Thorns"><Gem nameSpec="" skillId="ThornsPlayer" enabled="true"/></Skill><Skill enabled="true"><Gem nameSpec="" skillId="EnemyExplode" enabled="true"/></Skill></SkillSet>');
  assert.deepEqual(parsePobXml(xml).skills.map((sk) => sk.activeSkill.name), ['Spark', 'Thorns', 'Enemy Explode']);
});

test('RC16 the damage of one hit is never called DPS', () => {
  const build = readBuild({ stats: { CombinedDPS: 0, TotalDPS: 0, AverageDamage: 24000 } });
  assert.deepEqual([build.stats.combinedDps, build.stats.averageHit], [0, 24000]);
  const text = summarizeBuildForAi(build, analyzeBuild(build));
  assert.match(text, /Average Hit=24,000/);
  assert.match(text, /DPS=unknown/);
  assert.doesNotMatch(text, /DPS=24,000/);
});

test('RC16 a minion build shows the DPS of its minions', () => {
  assert.equal(readBuild({ stats: { CombinedDPS: 0 }, minion: { CombinedDPS: 5400 } }).stats.combinedDps, 5400);
});

test('RC16 block chance, passive points and empty jewel sockets are read as PoB2 shows them', () => {
  const build = readBuild({
    stats: { EffectiveBlockChance: 42 },
    // Class start, a quest reward, two passives and two jewel sockets, one of them filled.
    nodes: [54447, 34570, 40990, 27108, 26725, 61419],
    jewels: { 61419: rare('Ruby', '+5 to Strength') },
  });
  assert.equal(build.stats.blockChance, 42);
  assert.equal(build.passiveNodeCount, 4);
  assert.deepEqual(build.emptyJewelSockets, ['26725']);
});

// Resistances

test('RC16 somebody immune to Chaos damage has no broken Chaos number', () => {
  const build = readBuild({ stats: { Life: 1, EnergyShield: 4000, PhysicalMaximumHitTaken: 2783, ChaosMaximumHitTaken: 'inf' } });
  assert.equal(JSON.parse(JSON.stringify(build.stats)).chaosImmune, true);
  assert.match(summarizeBuildForAi(build, analyzeBuild(build)), /Max Hit Taken: Phys 2783 .* Chaos immune/);
  const lab = { scenarios: { bossing: { physMaxHit: 3000, chaosMaxHit: 0, chaosImmune: true } } };
  assert.match(summarizeBuildForAi(build, analyzeBuild(build, { pobLab: lab }), {}, lab), /Phys 3000 .* Chaos immune/);
});

test('RC16 a raised resistance cap is the target', () => {
  const stats = { FireResist: 75, ColdResist: 80, ColdResistOverCap: 12, LightningResist: 75, LightningResistOverCap: 3 };
  const build = readBuild({ level: 90, stats });
  const pobLab = { unbuffed: { fireRes: 75, fireResMax: 85, coldRes: 80, coldResMax: 80, lightningRes: 75, lightningResMax: 75 } };
  const analysis = analyzeBuild(build, { pobLab });
  assert.match(JSON.stringify(analysis.bottlenecks), /Fire Resistance Uncapped \(75% \/ 85%\)/);
  assert.doesNotMatch(JSON.stringify(analysis.bottlenecks), /(?:Cold|Lightning) Resistance/);
  assert.match(summarizeBuildForAi(build, analysis, null, pobLab), /Fire 75% \(cap 85%\)/);
  assert.deepEqual(parser.getEffectiveActResistances(build).cold, { value: 80, cap: 80, target: 80 }, 'a value with something left above it is the cap');
});

test('RC16 campaign resistances have one value and one target everywhere', () => {
  const build = readBuild({ level: 32, stats: { FireResist: -5, ColdResist: -5, LightningResist: -5 } });
  const eff = parser.getEffectiveActResistances(build);
  assert.equal(eff.fire.value, eff.fireRes);
  assert.equal(eff.fire.target, eff.target);
  assert.ok(eff.fire.value > -5 && eff.fire.target < 75);
  const text = summarizeBuildForAi(build, analyzeBuild(build));
  assert.ok(text.includes(`Fire ${eff.fireRes}% (target at this level ${eff.target}%)`), text.match(/Resistances:.*/)?.[0]);
});

// What the AI sees

test('RC16 the AI sees the main skill after many disabled groups, and hears what is not listed', () => {
  const off = Array.from({ length: 12 }, (_, i) => ({ enabled: false, gems: [`Old Skill ${i}`] }));
  const main = { gems: ['Lightning Arrow', support('Martial Tempo')] };
  const text = (skills, main_) => { const build = readBuild({ skills, main: main_ }); return summarizeBuildForAi(build, analyzeBuild(build)); };
  assert.match(text([...off, main], 13), /Lightning Arrow \(L10\/0q\) -> Supports: Martial Tempo/);
  const many = Array.from({ length: 15 }, (_, i) => ({ gems: [`Skill ${i}`] }));
  assert.match(text([...many, main], 16), /Lightning Arrow/);
  assert.match(text([...many, main], 16), /4 more enabled skills are not listed/);
});

test('RC16 the AI sees more jewels and hears how many are left out', () => {
  const sockets = [2491, 6230, 7960, 11753, 13511, 15438, 15484, 16878, 17820];
  const mods = Array.from({ length: 7 }, (_, i) => `+${i + 10} to Stat ${'abcdefg'[i]}`);
  const build = readBuild({ nodes: sockets, jewels: Object.fromEntries(sockets.map((id) => [id, rare('Ruby', ...mods)])) });
  const line = summarizeBuildForAi(build, analyzeBuild(build)).split('\n').find((row) => /Equipped Jewels/.test(row));
  assert.match(line, /\+15 to Stat f/);
  assert.match(line, /; 1 more not listed\)/);
  assert.match(line, /\| 1 more not listed$/);
});

// Prices

test('RC16 only what is certainly free is free', () => {
  for (const cost of ['0-5 ex', '0–1 div', '0 to 5 ex', '~0-3 ex', '0,5 div', 'Free base + 50 ex crafting', '0 ex + 30 ex crafting', 'Free base plus crafting', 'Free with 20 ex of crafting', 'Not free', 'Unknown']) {
    const { items, limits } = fitted(planOf([cost], { key: 'A' }), '5 div');
    assert.ok(!limits[0].isFree, cost);
    assert.ok(items[0].maxPrice > 0, cost);
  }
  for (const cost of ['Free', '0 ex', 'free (self-found)', 'No cost, you already own it']) assert.equal(fitted(planOf([cost], { key: 'A' }), '5 div').limits[0].isFree, true, cost);
  assert.equal(fitted(planOf(['0-5 ex'], { key: 'A' }), '5 div').items[0].maxPrice, 5);
});

test('RC16 a part without a price stays visible in the cost, the total and the text', () => {
  const { option, items, plan } = fitted(planOf(['10 ex + crafting cost', '5 ex']), '5 div');
  assert.equal(items[0].estimatedCost, '10 ex + crafting cost');
  assert.match(option.totalEstimatedCost, /15 ex \+ crafting cost/);
  assert.match(option.why, /no price for "crafting cost"/);
  assert.match(plan.recommendedReason, /unknown/);
  const cut = fitted(planOf(['40 ex + crafting cost'], { key: 'A' }), '20 ex');
  assert.match(cut.option.totalEstimatedCost, /crafting cost|Above your budget/);
});

test('RC16 an option above the budget is not recommended', () => {
  const crafting = fitted(planOf(['10 ex + 30 ex craft', '10 ex']), '20 ex');
  assert.equal(crafting.option.totalEstimatedCost, 'Above your budget');
  assert.equal(crafting.plan.recommendedOption, null);
  assert.equal(crafting.plan.noEligibleRecommendation, true);
  const others = { A: { title: 'Ring', why: 'Cheap.', items: [{ slot: 'Ring 1', title: 'Ring', estimatedCost: '5 ex' }] } };
  const moved = fitted(planOf(['10 ex + 30 ex craft', '10 ex'], { others }), '20 ex').plan;
  assert.equal(moved.recommendedOption, 'A');
  assert.match(moved.recommendedReason, /Option B costs more than your budget \(20 ex\)\. Option A fits your budget\./);
});

test('RC16 without an exchange rate no total claims to fit', () => {
  const above = fitted(planOf(['4 div + 20 ex crafting', '2 div']), '5 div', null);
  assert.equal(above.option.totalEstimatedCost, 'Above your budget');
  assert.notEqual(above.plan.recommendedOption, 'B');
  const open = fitted(planOf(['2 div + 20 ex crafting', '1 div']), '5 div', null);
  assert.equal(open.option.totalEstimatedCost, 'up to 3 div + 20 ex');
  assert.match(open.option.why, /exchange rate of ex is unknown right now, so the total cannot be compared with your budget \(5 div\)/);
});

test('RC16 prices with a leading decimal point or a decimal comma are read', () => {
  for (const half of ['.5 div', '0,5 div']) {
    const { option, items } = fitted(planOf([half, half]), '1 div');
    assert.deepEqual(items.map((item) => [item.maxPrice, item.priceCurrency]), [[150, 'exalted'], [150, 'exalted']], half);
    assert.equal(option.why, 'Good.');
  }
});

test('RC16 items beyond the limit of an option are named, not dropped in silence', () => {
  const { option } = fitted(planOf(['1 div', '1 div', '1 div', '1 div']), '5 div');
  assert.equal(option.items.length, parser.MAX_ITEMS_PER_PLAN_OPTION);
  assert.deepEqual(option.removedItems, ['Slot 4: Item 4']);
  for (const key of ['A', 'B', 'C', 'D']) assert.equal(fitted(planOf(['1 div', '1 div', '1 div'], { key }), '5 div').option.removedItems, undefined, key);
});

test('RC16 the items of a save-up plan share what is saved up', () => {
  const { option, items } = fitted(planOf(['4 div', '4 div'], { key: 'C', option: { extraNeeded: 'Save 3 more div' } }), '5 div');
  assert.deepEqual(items.map((item) => [item.estimatedCost, item.maxPrice]), [['4 div', 4], ['4 div', 4]]);
  assert.ok(fitted(planOf(['4 div', '4 div'], { key: 'C' }), '5 div').limits.every((limit) => limit.minPrice < 4));
  assert.equal(option.totalEstimatedCost, 'up to 8 div');
  assert.equal(option.extraNeeded, 'Save 3 more div');
});

test('RC16 random plans never hide a cost, never go over the budget and stay as they are when they fit', () => {
  let seed = 11;
  const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  const pick = (list) => list[Math.floor(random() * list.length)];
  for (let run = 0; run < 3000; run += 1) {
    const amounts = Array.from({ length: 1 + Math.floor(random() * 3) }, () => ({ base: 1 + Math.floor(random() * 40), extra: pick([0, 0, 1 + Math.floor(random() * 40)]), isFree: random() < 0.2, isOpen: random() < 0.2 }));
    const costs = amounts.map(({ base, extra, isFree, isOpen }) => [isFree ? 'Free base' : `${pick(['', '~', '0-'])}${base} ex`, extra && `${extra} ex crafting`, isOpen && 'a rune'].filter(Boolean).join(' + '));
    const known = amounts.reduce((sum, { base, extra, isFree }) => sum + (isFree ? 0 : base) + extra, 0);
    const isOpen = amounts.some((amount) => amount.isOpen);
    const { option, plan } = fitted(planOf(costs), '60 ex');
    const total = option.totalEstimatedCost;
    const shown = [...total.matchAll(/([\d.]+) ex/g)].reduce((sum, [, amount]) => sum + Number(amount), 0);
    const context = `${costs.join(' / ')} => ${total}`;
    if (costs.length > 1) assert.ok(shown <= 60.01, context);
    if (isOpen) assert.match(total, /a rune|Above your budget/, context);
    if (known <= 60 && !isOpen) {
      assert.deepEqual(option.items.map((item) => item.estimatedCost), costs, context);
      assert.equal(option.why, 'Good.', context);
    }
    if (known > 60 && !isOpen) assert.match(option.why, /limited to your budget|more than your budget/, context);
    assert.equal(plan.recommendedOption === 'B', total !== 'Above your budget', context);
  }
});

// Trade links

const filtersOf = (query) => Object.fromEntries(query.query.stats.flatMap((group) => group.filters).map((filter) => [filter.id, filter.value]));

test('RC16 every advertised requirement is in the Trade search, with its number', () => {
  const built = parser.buildUpgradeTradeQuery({
    title: '30% MS boots', category: 'armour.boots', targetMods: [{ template: '#% increased Movement Speed', min: 25 }, { template: '# to maximum Life', min: 60 }],
    targetStats: ['30% Movement Speed', '+80-100 to maximum Life', '+30% to Fire Resistance', '+30% to Cold Resistance'],
  });
  const filters = filtersOf(built);
  assert.equal(filters[parser.POE2_FALLBACK_STAT_IDS['#% increased movement speed']].min, 30);
  assert.equal(filters[parser.POE2_FALLBACK_STAT_IDS['# to maximum life']].min, 80);
  assert.equal(filters[parser.POE2_FALLBACK_STAT_IDS['#% to fire resistance']].min, 30);
  assert.equal(filters[parser.POE2_FALLBACK_STAT_IDS['#% to cold resistance']].min, 30);
  assert.deepEqual(built.unresolvedTargetMods, []);
});

// Guards what already worked: the server only has to pass the preference on.
test('RC16 the trade preference decides which listings a link shows', () => {
  const status = (tradeMode) => JSON.stringify(parser.buildUpgradeTradeQuery({ category: 'armour.boots', tradeMode }).query.status);
  assert.equal(new Set(['instant', 'whisper', 'both'].map(status)).size, 3);
});

test('RC16 a unique is searched by its name alone', () => {
  const { query, unresolvedTargetMods } = parser.buildUpgradeTradeQuery({ uniqueName: 'Headhunter', category: 'accessory.belt', equipmentFilters: { ar: { min: 100 } } });
  assert.equal(query.name, 'Headhunter');
  assert.equal(query.filters.equipment_filters, undefined);
  assert.ok(unresolvedTargetMods.some((mod) => /100\+ Armour/.test(mod)));
  assert.equal(parser.buildUpgradeTradeQuery({ uniqueName: 'Runemastered Trampletoe' }).query.name, 'Trampletoe');
});

// Share links and guides

const codeOf = (xml) => zlib.deflateSync(Buffer.from(xml)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');

/** Answers every request from `pages`, by URL. Everything else is a 404. */
function fakeWeb(t, pages) {
  const asked = [];
  t.mock.method(dns.promises, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }]);
  t.mock.method(globalThis, 'fetch', async (url) => {
    asked.push(String(url));
    return pages[url] === undefined ? new Response('gone', { status: 404 }) : new Response(pages[url]);
  });
  return asked;
}

test('RC16 a poe2db.tw share link is read', async (t) => {
  fakeWeb(t, { 'https://poe2db.tw/pob/abc123XY/raw': codeOf(buildXml({ level: 77 })) });
  const target = await parser.parseTargetBuildInput('https://poe2db.tw/pob/abc123XY');
  assert.equal(target.kind, 'pob2');
  assert.equal(target.targetBuild.level, 77);
  assert.ok(parser.looksLikePobCode('https://poe2db.tw/pob/abc123XY'));
});

test('RC16 a share site that answers with something else is asked at its other address', async (t) => {
  const asked = fakeWeb(t, { 'https://pobb.in/abc123XY/raw': '<html>Please wait</html>', 'https://pobb.in/pob/abc123XY': codeOf(buildXml({ level: 66 })) });
  const xml = await parser.resolvePobInputToXml('https://pobb.in/abc123XY');
  assert.equal(asked.length, 2);
  assert.equal(parsePobXml(xml).level, 66);
});

test('RC16 a broken code, a build of the first game or a dead share link is no guide', async (t) => {
  fakeWeb(t, {});
  const code = codeOf(buildXml({ skills: Array.from({ length: 20 }, (_, i) => ({ gems: [`Skill ${i * 7919}`] })) }));
  const poe1 = codeOf(buildXml({ root: 'PathOfBuilding' }));
  const errorOf = async (input) => {
    const target = await parser.parseTargetBuildInput(input);
    assert.equal(target.kind, 'invalid', input.slice(0, 40));
    return target.error;
  };
  assert.match(await errorOf(code.slice(0, 300)), /incomplete or damaged/);
  assert.match(await errorOf(code.slice(0, 50)), /incomplete or damaged/);
  assert.match(await errorOf(code.slice(40)), /incomplete or damaged/);
  assert.match(await errorOf(poe1), /Path of Exile 1/);
  assert.match(await errorOf('https://pobb.in/abc123XY'), /this link/);
  const note = await parser.parseTargetBuildInput('Lightning Spear Amazon with Herald of Thunder for early maps, no uniques needed at all');
  assert.equal(note.kind, 'note');
  assert.equal((await parser.parseTargetBuildInput('Lightning-Spear-Amazon-early-maps-no-uniques-needed')).kind, 'note');
  assert.equal((await parser.parseTargetBuildInput('https://mobalytics.gg/poe-2/builds/spark')).kind, 'url');
});

test('RC16 a build code inside other text is read as the target build, and a heart is no code', async (t) => {
  fakeWeb(t, {});
  const code = codeOf(buildXml({ level: 77, skills: Array.from({ length: 20 }, (_, i) => ({ gems: [`Skill ${i * 7919}`] })) }));
  for (const input of [`"${code}"`, `\`\`\`\n${code}\n\`\`\``, `My build: ${code}`]) {
    assert.equal((await parser.parseTargetBuildInput(input)).targetBuild?.level, 77, input.slice(0, 12));
  }
  assert.equal((await parser.parseTargetBuildInput(`My build: ${code.slice(0, 300)}`)).kind, 'invalid');
  assert.equal((await parser.parseTargetBuildInput('<3 Lightning Arrow Deadeye')).kind, 'note');
  assert.equal((await parser.parseTargetBuildInput('Earthquake-Warbringer-with-Hammer')).kind, 'note');
});

test('RC16 the target comparison looks at the supports of each skill', () => {
  const target = readBuild({ skills: [{ gems: ['Spark', support('Lightning Penetration')] }, { gems: ['Comet'] }] });
  const missing = (skills) => parser.diffCurrentVsTargetBuild(readBuild({ skills }), target).split('Missing Target Skills')[1] || '';
  assert.match(missing([{ gems: ['Spark'] }, { gems: ['Comet', support('Lightning Penetration')] }]), /Spark — missing supports: Lightning Penetration/);
  assert.match(missing([{ gems: ['Spark', support('Lightning Penetration', { enabled: false })] }, { gems: ['Comet'] }]), /Spark — missing supports: Lightning Penetration/);
  assert.match(missing([{ gems: ['Spark', support('Lightning Penetration')] }, { enabled: false, gems: ['Comet'] }]), /Comet — TURNED OFF/);
  assert.equal(missing([{ gems: ['Spark'] }, { gems: ['Spark', support('Lightning Penetration')] }, { gems: ['Comet'] }]), '');
});

test('RC16 the target comparison finds missing unique jewels and ignores swapped rings', () => {
  const ring = (name) => unique(name, 'Gold Ring', '+10 to Strength');
  const target = readBuild({ nodes: [26725], jewels: { 26725: unique('Bright Heart', 'Ruby', '+5 to Strength') }, items: { 'Ring 1': ring('First Ring'), 'Ring 2': ring('Second Ring') } });
  const swapped = parser.diffCurrentVsTargetBuild(readBuild({ items: { 'Ring 1': ring('Second Ring'), 'Ring 2': ring('First Ring') } }), target);
  const uniques = swapped.split('Missing Target Uniques:')[1].split('\n\n')[0];
  assert.match(uniques, /Bright Heart/);
  assert.doesNotMatch(uniques, /Ring\b/);
  const twice = readBuild({ items: { 'Ring 1': ring('First Ring'), 'Ring 2': ring('First Ring') } });
  assert.match(parser.diffCurrentVsTargetBuild(readBuild({ items: { 'Ring 1': ring('First Ring') } }), twice), /Missing Target Uniques:\n- \[Ring 2\] First Ring/);
});

// Coach

const sim = (more = {}) => ({ ok: true, kind: 'item', label: 'Ring', dpsDeltaPct: 5, dpsMetricLabel: 'DPS', ehpDeltaPct: 1, lifeDelta: 10, esDelta: 0, perSkill: [], warnings: [], ...more });

test('RC16 the main skill the Coach recommends has the number that PoB2 gives its group', () => {
  const build = readBuild({ skills: [{ gems: [] }, { gems: ['Spark'], enabled: false }, { gems: ['Comet'] }, { gems: ['Arc'] }] });
  build.skills.push({ activeSkill: { name: 'Fireball' }, index: null, pendingNoteOnly: true });
  assert.deepEqual(parser.normalizeRecommendedMainSkills(['Arc', 'comet'], build, ['Spark']), { skillNames: ['Arc', 'Comet'], socketGroupIndices: [4, 3] });
  assert.equal(parser.normalizeRecommendedMainSkills(['Fireball'], build, []), null, 'PoB2 cannot calculate a skill that is only a note');
});

test('RC16 the Coach reads which damage a calculation measured, and its numbers', () => {
  const text = parser.formatSimulationResultsForCoach([
    sim({ dpsDeltaPct: 12, dpsMetricLabel: 'Avg Hit', perSkill: [{ skillName: 'Comet', metricLabel: 'Avg Hit', before: 100, after: 112, dpsDeltaPct: 12 }] }),
    sim({ dpsDeltaPct: undefined, fromZero: true, perSkill: [{ skillName: 'Spark', metricLabel: 'DPS', before: 0, after: 500, fromZero: true }] }),
  ]);
  assert.match(text, /Average hit \+12% \[Comet: Average hit \+12% \(100→112\)\]/);
  assert.doesNotMatch(text, /DPS \+12%|undefined/);
  assert.match(text, /Spark: DPS from zero \(0→500\)/);
});

test('RC16 the Coach reads every warning of a calculation, in the plan too', () => {
  const problem = sim({ dpsDeltaPct: 15, warnings: ['Short 20 Strength', 'Fire Res -10% (75% → 65%)', 'Requires Level 90 (you are Lvl 80)'], unrecognizedMods: ['Grants a new power'], unapplied: ['Add gem Test'] });
  const plan = { shoppingOptions: { A: { title: 'Ring', items: [{ slot: 'Ring 1', title: 'Ring', liveListings: [{ name: 'Storm Ring', priceText: '1 divine', pobSim: problem }] }] } } };
  for (const text of [parser.formatSimulationResultsForCoach([problem]), parser.formatShopperPlanForCoach(plan), parser.formatShopperPlanForCoach({ shoppingOptions: {} }, problem)]) {
    for (const part of ['+15%', 'Short 20 Strength', 'Requires Level 90', 'Grants a new power', 'Add gem Test']) assert.ok(text.includes(part), part);
  }
});

test('RC16 the Coach reads each problem of a calculation once, and no level for a gem without one', () => {
  const warnings = ['Old Shield is taken off: it cannot be worn together with Storm Bow', 'Not in these numbers, because Path of Building 2 cannot calculate it: Grants a new power'];
  const text = parser.formatSimulationResultsForCoach([sim({ warnings, unrecognizedMods: ['Grants a new power'], offhandCleared: true })]);
  assert.equal(text.match(/Grants a new power/g).length, 1);
  assert.doesNotMatch(text, /offhand item/);
  const gems = parser.formatSimulationResultsForCoach([{ ok: true, kind: 'query', queryType: 'gems', query: 'fire', results: [{ name: 'Fire Attunement', isSupport: true, tier: 1, reqLevel: 0 }, { name: 'Fireball', reqLevel: 11 }] }]);
  assert.match(gems, /Fire Attunement \[Support, T1\].*Fireball \[Active, reqLv11\]/);
});

test('RC16 the Coach reads the whole text of a unique item, and that a search found more than it shows', () => {
  const summary = Array.from({ length: 12 }, (_, i) => `Modifier number ${i + 1} of this belt does something`).join(' | ');
  const results = Array.from({ length: 15 }, (_, i) => ({ name: `Belt ${i + 1}`, base: 'Heavy Belt', summary }));
  const text = (more) => parser.formatSimulationResultsForCoach([{ ok: true, kind: 'query', queryType: 'uniques', query: 'belt', results, ...more }]);
  assert.match(text({}), /Modifier number 12 of this belt does something/, 'RC15 stopped after 180 characters');
  assert.match(text({ matchCount: 40 }), /PoB2 Uniques Query \("belt", 8 of 40 matches\): Belt 1 /);
  assert.match(text({ matchCount: 1, results: results.slice(0, 1) }), /PoB2 Uniques Query \("belt"\): Belt 1 /);
  const gems = parser.formatSimulationResultsForCoach([{ ok: true, kind: 'query', queryType: 'gems', query: 'fire', matchCount: 90, results: [{ name: 'Fireball' }] }]);
  assert.match(gems, /PoB2 Gems Query \("fire", 1 of 90 matches\)/);
});

test('RC16 the Coach reads the mana change of items and bundles', () => {
  const stats = (mana, manaCost, netManaRegen) => ({ mana, manaCost, netManaRegen });
  const text = parser.formatSimulationResultsForCoach([sim({ before: stats(500, 20, 3), after: stats(450, 25, -2), manaDelta: { costBefore: 20, costAfter: 25, netBefore: 3, netAfter: -2 } }), sim({ manaDelta: -20 })]);
  assert.match(text, /Mana 500→450, Mana cost 20→25, Net mana per second 3→-2/);
  assert.match(text, /Mana -20/);
});

test('RC16 the Coach sees every option and item of a long plan, and every note about its listings', () => {
  const listing = (i) => ({ id: `id${i}`, name: 'Storm Ring', priceText: '1 divine', explicitMods: Array.from({ length: 6 }, (_, k) => `+${40 + k} to a rather long modifier name`), pobSim: sim() });
  const item = (key, i) => ({ slot: `Slot ${key}${i}`, title: 'Resistance ring', estimatedCost: '1 div', targetStats: ['+30% to Fire Resistance'], liveListings: Array.from({ length: 4 }, (_, k) => listing(k)), tradeSearchNote: `Note ${key}${i}: these listings are not filtered.` });
  const option = (key) => ({ title: `Option ${key}`, why: 'Good.', totalEstimatedCost: '3 div', items: [0, 1, 2].map((i) => item(key, i)), removedItems: [`Belt: Belt ${key}`] });
  const text = parser.formatShopperPlanForCoach({ recommendedOption: 'D', shoppingOptions: { A: option('A'), B: option('B'), C: option('C'), D: option('D') } });
  assert.match(text, /Option D \[RECOMMENDED\]/);
  for (const key of ['A', 'B', 'C', 'D']) {
    for (const i of [0, 1, 2]) assert.ok(text.includes(`[Slot ${key}${i}]`) && text.includes(`Note ${key}${i}:`), `${key}${i}`);
    assert.ok(text.includes(`Belt ${key}`));
  }
  assert.match(text, /more live listings are not shown here/);
  assert.ok(text.length < 10000);
});

test('RC16 the Coach hears that listings were not filtered when only the flags say so', () => {
  const text = parser.formatShopperPlanForCoach({ shoppingOptions: { A: { title: 'Ring', items: [{ slot: 'Ring 1', title: 'Ring', statlessFallback: true, unresolvedTargetMods: ['+3 to Test'] }] } } });
  assert.match(text, /did not filter by \+3 to Test/);
});

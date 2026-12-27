'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
require('./helpers/isolated-env');
const { parsePoe2Item } = require('../hub/item-parser');
const { Poe2TradeClient } = require('../hub/trade');
const { CurrencyRatesClient } = require('../hub/currency');
const { normalizeProspectiveItem, buildAutoPriceQuery, mergeCurrencyRates } = require('../hub/rare-auto-pricer');
const parser = require('../hub/pob-parser');
const { KnowledgeBase } = require('../hub/kb');
const { offlineMemoryOps } = require('../hub/ai');
const { parseWhisperLine } = require('../overlay/client-log');
const { isSafeTownOrHideout } = require('../overlay/pause-guard');
const { logLine, pobXml } = require('./helpers/renderer-page');

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rc17-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('RC17 the cost of the Omen is reserved before searching for the base', () => {
  const item = { estimatedCost: '10 ex for the base, 15 ex for an Omen' };
  const plan = { recommendedOption: 'A', shoppingOptions: { A: { items: [item] } } };
  const limits = parser.fitPlanToBudget(plan, { budgetCap: parser.parseBudgetToTradeCap('20 ex'), currencyRatesMap: { exalted: 1 } });
  assert.equal(limits.get(item).maxPrice, 5);
  assert.match(plan.shoppingOptions.A.totalEstimatedCost, /5 ex \+ 15 ex/);
});

test('RC17 resistance changes preserve overcap and never shift a live scenario twice', () => {
  const build = { level: 85, configResistancePenalty: -10, stats: { fireRes: 65, coldRes: 75, coldResOverCap: 40 } };
  const stats = parser.getEffectiveActResistances(build);
  assert.equal(stats.fireRes, 15);
  assert.equal(stats.coldRes, 65);
  assert.equal(parser.getEffectiveActResistances(build, { fireRes: 25 }).fireRes, 25);
  assert.equal(parser.getEffectiveActResistances({ ...build, liveResAdjusted: true }).fireRes, 65);
});

test('RC17 use the selected copy of a gem and respect Spirit and charm keystones', () => {
  const skills = [1, 2].map((index) => ({ index, activeSkill: { name: 'Spark', quality: index === 2 ? 20 : 0 } }));
  assert.equal(parser.adviceSkillGroup({ skills }, ['Spark'], [2]), skills[1]);
  assert.deepEqual(parser.buildRestrictions({ passiveNodes: [14793, 25100] }), { noSpirit: true, noCharms: true, halfSpirit: false });
  assert.equal(parser.buildRestrictions({ keystones: ['Lord of the Wilds'] }).halfSpirit, true);
  const families = require('../hub/skill-level-types.json');
  assert.equal(families.spark, 'Spell');
  assert.equal(families['skeletal sniper'], 'Minion');
});

test('RC17 Trade uses the character level and average added damage', () => {
  const { query } = parser.buildUpgradeTradeQuery({ requiredLevel: 44, category: 'accessory.ring' });
  assert.deepEqual(query.filters.req_filters.filters.lvl, { max: 44 });
  const stats = new Map([['adds # to # lightning damage', [{ id: 'explicit.stat_1337', text: 'Adds # to # Lightning Damage', type: 'explicit' }]]]);
  assert.equal(parser.resolveTradeStatFilter('Adds 1 to 200 Lightning Damage', stats)?.value.min, 100.5);
});

test('RC17 hybrid modifiers occupy one affix and None leaves a suffix open', () => {
  const bow = ['Rarity: RARE', 'Doom Shot', 'Double Limb Bow', 'Crafted: true', 'Prefix: A', 'Prefix: B', 'Prefix: C',
    'Suffix: D', 'Suffix: E', 'Suffix: None', 'Implicits: 0', '80% increased Physical Damage', '+120 to Accuracy Rating',
    'Adds 10 to 20 Cold Damage', 'Adds 10 to 25 Fire Damage', '+15 to Dexterity', '10% increased Attack Speed'].join('\n');
  const xml = pobXml({ name: 'Hero' }).replace(/<Items[\s\S]*?<\/Items>/, `<Items activeItemSet="1"><Item id="1">\n${bow}\n</Item><ItemSet id="1"><Slot name="Weapon 1" itemId="1"/></ItemSet></Items>`);
  assert.equal(parser.parsePobXml(xml).equipped['Weapon 1']?.openSlots, 1);
});

test('RC17 manual Price Check separates identification, corruption, mirrored and sanctified copies', (t) => {
  const trade = new Poe2TradeClient(temp(t));
  for (const end of ['Corrupted', 'Twice Corrupted', 'Mirrored', 'Sanctified', 'Unidentified']) {
    const parsedItem = parsePoe2Item('Item Class: Rings\nRarity: Rare\nDoom Loop\nSapphire Ring\n--------\nItem Level: 80\n--------\n' + end);
    const f = trade.buildTradeQuery({ parsedItem }).query.filters.misc_filters.filters;
    assert.equal(f.identified.option, String(end !== 'Unidentified'));
    assert.equal(f.mirrored.option, String(end === 'Mirrored'));
    assert.equal(f.sanctified.option, String(end === 'Sanctified'));
    if (/Corrupted/.test(end)) {
      assert.equal(f.twice_corrupted.option, String(end.startsWith('Twice')));
      assert.deepEqual(buildAutoPriceQuery(parsedItem).query.filters.misc_filters.filters.twice_corrupted, f.twice_corrupted);
    }
  }
});

test('RC17 match socket count and quality on cut gems and clear a waystone tier completely', (t) => {
  const trade = new Poe2TradeClient(temp(t));
  const parsedItem = parsePoe2Item('Item Class: Skill Gems\nRarity: Gem\nSpark\n--------\nLevel: 20\nQuality: +20%\nSockets: S S S S S\n--------\nCorrupted');
  const f = trade.buildTradeQuery({ parsedItem }).query.filters;
  assert.deepEqual(f.type_filters.filters.quality, { min: 20, max: 20 });
  assert.deepEqual(f.misc_filters.filters.gem_sockets, { min: 5, max: 5 });
  const stone = { isWaystone: true, waystoneTier: 15, baseType: 'Waystone (Tier 15)' };
  const { query } = trade.buildTradeQuery({ parsedItem: stone, options: { minWaystoneTier: '' } });
  assert.equal(query.type, undefined);
  assert.equal(query.filters.map_filters?.filters.map_tier, undefined);
});

test('RC17 defensive Trade weights and bounds stay negative, total Chaos uses the official wording', () => {
  const item = { itemClass: 'Body Armours', rarity: 'Rare', mods: [
    { text: 'Hits have 20% reduced Critical Hit Chance against you', tradeStatNegated: true, tradeStatId: 'explicit.stat_1' },
    { text: '+17% to Cold and Chaos Resistances', tradeStatId: 'explicit.stat_2' },
  ] };
  const resolvedStatIds = new Map([['#% total to chaos resistance', [{ type: 'pseudo', id: 'pseudo.totalChaos' }]]]);
  const groups = buildAutoPriceQuery(item, { resolvedStatIds }).query.stats;
  assert.ok(groups.every(({ type }) => ['and', 'count', 'not'].includes(type)));
  const filters = groups.flatMap(({ filters }) => filters);
  assert.ok(filters.find((m) => m.id === 'explicit.stat_1').value.max < 0);
  assert.ok(filters.some((m) => m.id === 'pseudo.totalChaos'));
});

test('RC17 project only legal quality and rune gains and retire missing rates after a refresh', () => {
  const armour = { itemClass: 'Body Armours', rarity: 'Rare', quality: 0, runeSockets: 2, filledRuneSockets: 0, evasion: 600 };
  for (const flag of ['mirrored', 'corrupted', 'sanctified']) {
    const result = normalizeProspectiveItem({ ...armour, [flag]: true });
    assert.equal(result.qualityGain, 0);
    assert.equal(result.upgradeCostEx, 0);
  }
  for (const text of ['100% increased Evasion Rating', '100% increased Armour and Evasion']) {
    assert.equal(normalizeProspectiveItem({ ...armour, mods: [{ text }] }).evasion, 835);
  }
  assert.equal(normalizeProspectiveItem({ ...armour, itemClass: 'Wands' }).addedSpellDamage, 80);
  const refreshed = { fullSnapshot: true, rates: [] };
  assert.equal(mergeCurrencyRates(refreshed, { divineExaltedRate: 123, exaltedConversionVerified: true }), refreshed);
});

test('RC17 price the right tablet and discover exchange names outside their guessed categories', async (t) => {
  const client = new CurrencyRatesClient(temp(t), { fetchImpl: async () => { throw new Error('Unexpected request'); } });
  const samples = { Forgemarks: ['Sovereign Iron'], Fragments: ["Zarokh's Reliquary Key: Against the Darkness"], Verisium: ['Starlit Ore', 'Ancient Crest', 'Raven-Touched Shard'] };
  const index = Object.fromEntries(Object.entries(samples).map(([k, names]) => [k, names.map((name) => ({ name, exaltedValue: 12 }))]));
  client.getOfficialExchangeHistory = async (league) => {
    assert.equal(league, 'Standard');
    return { rates: Object.values(index).flat(), divineExaltedRate: 5.5, hour: 49, possiblyTruncated: false };
  };
  client.getCategory = async (_, cat) => ({ rates: cat === 'PrecursorTablets'
    ? ['normal', 'magic', 'rare'].map((variant, i) => ({ name: 'Irradiated Tablet', variant, exaltedValue: 10 + i }))
    : index[cat] || [] });
  for (const [i, rarity] of ['Normal', 'Magic', 'Rare'].entries()) {
    const base = i === 1 ? 'Brimming Irradiated Tablet of the Hunt' : 'Irradiated Tablet';
    const quote = await client.lookupItem('Standard', base, 'Tablets', null, rarity, base);
    assert.equal(quote?.exaltedValue, 10 + i);
  }
  for (const name of Object.values(samples).flat()) {
    assert.equal((await client.lookupItem('Standard', name, 'Stackable Currency'))?.exaltedValue, 12, name);
  }
});

test('RC17 only true hideout instances are safe, and bulk whispers retain both quantities', () => {
  assert.equal(isSafeTownOrHideout('Felled Hideout', 'MapHideoutFelled_Claimable'), false);
  assert.equal(isSafeTownOrHideout('Felled Hideout', 'HideoutFelled'), true);
  const whisper = parseWhisperLine(logLine("@From Buyer: Hi, I'd like to buy your 300 Exalted Orb for my 1 Divine Orb"));
  assert.deepEqual([whisper.isTrade, whisper.item, whisper.price], [true, '300 Exalted Orb', '1 Divine Orb']);
});

test('RC17 memory keeps a named unique but not an ambiguous reference', () => {
  const remember = (text) => offlineMemoryOps({}, [{ role: 'user', text }]);
  assert.match(JSON.stringify(remember('I want to keep the Headhunter belt.')), /Headhunter/);
  assert.deepEqual(remember('I want to keep this belt.'), []);
});

test('RC17 the KB browser finds partial terms across all notes, and a zone matches whole words only', () => {
  const kb = new KnowledgeBase(path.join(__dirname, '..', 'kb'));
  const life = kb.selectAutoAnswerHits('Where do I get the permanent life bonus?');
  if (life.length) {
    const answer = life.map((s) => s.body).join('\n');
    assert.match(answer, /Candlemass/);
    assert.match(answer, /The Cisterns/);
  }
  assert.ok(!kb.findByZone('Port').some((s) => /Support Gems/.test(s.heading)));
  kb.sections.push(...Array.from({ length: 14 }, (_, i) => ({ heading: 'Starlight Rings ' + i, body: 'Text', zone: 'Port', sourceFile: 'personal_notes.md' })));
  assert.equal(kb.browse('starlight ring').length, 14);
  assert.equal(kb.browse('不存在').length, 0);
  assert.equal(kb.findByZone('Port')[0].heading, 'Starlight Rings 13');
});

const { startMainApp, showInGame, bringToFront } = require('./helpers/main-app');
const { enter, login, logText, levelUp, savedBuild } = require('./helpers/renderer-page');
const { ClientLogWatcher } = require('../overlay/client-log');
const { scanClientLogForVerisium, VERISIUM_CATALOG } = require('../overlay/verisium-tracker');
const { adoptOldSourceData } = require('../overlay/old-source-data');
const { AgentInboxManager } = require('../hub/agent-inbox');
const { Pob2Bridge } = require('../overlay/pob-bridge');
const { saveConfig, loadConfig } = require('../hub/config');

test('RC17 Price Check still pauses a claimable Atlas map but never dispatches from a stale OCR frame', async (t) => {
  const clientLog = logText(login(), logLine('Generating level 80 area "MapHideoutFelled_Claimable" with seed 1234'), enter('Felled Hideout'), levelUp('Hero', 90));
  const app = await startMainApp(t, { clientLog });
  await bringToFront(app, 'Path of Exile 2');
  const press = () => app.hotkeys.get('CommandOrControl+D')();
  showInGame(app);
  let revision = '1';
  app.helper.replies.MENU_VERSION = () => revision;
  const screen = app.helper.replies.OCR_FILE;
  app.helper.replies.OCR_FILE = () => { revision = '2'; return screen; };
  await press();
  assert.equal(app.helper.sent('CAPTURE_PAUSE_OCR').length + app.helper.sent('OCR_FILE').length, 1);
  assert.equal(app.helper.sent('PAUSE').length, 0);
  app.helper.replies.OCR_FILE = screen;
  await press();
  assert.equal(app.helper.sent('PAUSE').length, 1);
  assert.match(app.helper.sent('PAUSE')[0].arg, /\|2$/);
});

test('RC17 a folder with the game title does not receive game hotkeys', async (t) => {
  const app = await startMainApp(t);
  app.helper.replies.POE_FOREGROUND_ID = '';
  await bringToFront(app, 'Path of Exile 2');
  assert.equal(app.hotkeys.has('CommandOrControl+D'), false);
});

test('RC17 reused name archives even a build and chat saved after the old level but before the new login', async (t) => {
  const at = '2026-12-15T12:00:00.000Z';
  const app = await startMainApp(t, {
    files: {
      'builds/Hero.json': savedBuild('Hero', { level: 20, build: { importedAt: at } }),
      'builds/Hero.memory.json': { characterName: 'Hero', updatedAt: at, chatMessages: [{ role: 'user', text: 'Old gear', at }] },
    },
    config: { characterLevels: { hero: { level: 60, at: '2026/12/10 10:00:00' } } },
    clientLog: logText(login(), enter('Clearfell'), levelUp('Hero', 25)),
  });
  assert.equal(app.pobBridge.loadSavedBuild('Hero'), null);
  assert.equal(app.pobBridge.loadCharacterMemory('Hero').chatMessages.length, 0);
});

test('RC17 interrupted adoption restores missing settings and notes without replacing newer data', (t) => {
  const dir = temp(t);
  const target = path.join(dir, 'public');
  const stage = path.join(target, 'old-source-data.ready');
  fs.mkdirSync(path.join(stage, 'data'), { recursive: true });
  for (const [base, value] of [[stage, 'prior'], [target, 'current']]) fs.writeFileSync(path.join(base, 'overlay-config.json'), value);
  for (const name of ['settings.json', 'personal_notes.md']) fs.writeFileSync(path.join(stage, 'data', name), name);
  adoptOldSourceData({ getPath: (name) => name === 'appData' ? dir : target });
  assert.equal(fs.readFileSync(path.join(target, 'overlay-config.json'), 'utf8'), 'current');
  for (const name of ['settings.json', 'personal_notes.md']) assert.equal(fs.readFileSync(path.join(target, 'data', name), 'utf8'), name);
});

test('RC17 buff books before a restart follow the login, and another book prompts instead of vanishing', () => {
  const watcher = new ClientLogWatcher();
  const grants = [];
  watcher.on('quest-progress', (event) => grants.push(event));
  const book = logLine(': You have received 2 Passive Skill Points.');
  watcher._parseChunk(logText(login(), enter('Hunting Grounds'), book), true);
  watcher._parseChunk(logText(levelUp('Hero', 8), book), false);
  assert.deepEqual(grants.map((e) => [e.characterName, e.rewardId || e.kind]), [['Hero', 'a1_crowbell_sp'], ['Hero', 'reward-prompt']]);
});

test('RC17 a later party session preserves the earlier solo runestone and the three ancient runes are available', async (t) => {
  const file = path.join(temp(t), 'Client.txt');
  fs.writeFileSync(file, logText(login(), enter('Hunting Grounds'), levelUp('Hero', 9),
    logLine("Farrow: These inscriptions... I've never laid eyes on them before."), login(), enter('Clearfell'),
    logLine(': Hero has joined the area.'), levelUp('Other', 33)));
  const result = await scanClientLogForVerisium(file, { characterName: 'Hero' });
  assert.ok(result.detected.v_a1_hunting_grounds);
  for (const name of ['Blades', 'Extraction', 'Mechanism']) assert.ok(JSON.stringify(VERISIUM_CATALOG).includes('Ancient Rune of ' + name));
});

test('RC17 a goal edit and undo preserve an independent playstyle setting', (t) => {
  const bridge = new Pob2Bridge({ userDataDir: temp(t) });
  const expected = bridge.saveCharacterMemory('Hero', { coreProfile: { targetContent: 'mapping' }, playstyle: { farmingGoal: 'mapping' } });
  bridge.saveCharacterMemory('Hero', { playstyle: { tradeMode: 'instant' } });
  const saved = bridge.saveCharacterMemory('Hero', { goalUpdate: { coreProfilePatch: { targetContent: 'bossing' }, expected, source: 'intake' } });
  assert.equal(saved.goalChange.applied, true);
  const undone = bridge.saveCharacterMemory('Hero', { undoGoalUpdate: saved.goalChange });
  assert.equal(undone.playstyle.tradeMode, 'instant');
  assert.equal(undone.coreProfile.targetContent, 'mapping');
});

test('RC17 a model explicitly selected now survives save and reload', (t) => {
  const settings = path.join(temp(t), 'settings.json');
  saveConfig({ aiProvider: 'xai', aiModels: { xai: 'grok-3-mini' } }, settings);
  assert.equal(loadConfig(settings).aiModels.xai, 'grok-3-mini');
});

test('RC17 the local inbox accepts the numeric answer zero', (t) => {
  const dataDir = temp(t);
  const inbox = new AgentInboxManager({ dataDir, inboxDir: path.join(dataDir, 'inbox') });
  const q = inbox.createQuestion({ question: 'How many?' });
  const answers = [];
  inbox.on('answer', (record) => answers.push(record.answer));
  fs.writeFileSync(q.answerTargetJson, JSON.stringify({ answer: 0 }));
  inbox.scanAnswersFolder();
  assert.deepEqual(answers, ['0']);
});

test('RC17 rapid Ask and chat repeats wait for release even after the action finishes', async (t) => {
  const { createShortcutRegistry } = require('../overlay/shortcut-registry');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const callbacks = new Map();
  let held = true;
  let count = 0;
  const registry = createShortcutRegistry({
    register(key, fn) { callbacks.set(key, fn); return true; },
    unregisterAll() { callbacks.clear(); },
  }, async () => held);
  registry.apply(['Alt+S', 'F5'].map((key, i) => ({
    key, id: i ? 'chat0' : 'screenAsk', run: () => count++, isActive: true,
  })));
  for (const press of callbacks.values()) {
    held = true;
    await press();
    await press();
    held = false;
    t.mock.timers.tick(50);
    await new Promise((resolve) => setImmediate(resolve));
    await press();
  }
  registry.clear();
  assert.equal(count, 4);
});

test('RC17 launching with remembered auto-start leaves the Windows choice alone', async (t) => {
  const app = await startMainApp(t, { config: { autoStartWithPoe2: true },
    loginItem: { path: process.execPath, openAtLogin: true, enabled: true } });
  await app.invoke('overlay:save-client-config', { autoStartWithPoe2: true, buildCard: 'Revised' });
  assert.deepEqual(app.loginSettings, []);
  await app.invoke('overlay:save-client-config', { autoStartWithPoe2: false });
  if (['win32', 'darwin'].includes(process.platform)) assert.equal(app.loginSettings[0].openAtLogin, false);
});

test('RC17 an inaccessible log cannot confirm the player is still in town', async (t) => {
  const app = await startMainApp(t, { clientLog: logText(login(), enter('Clearfell Encampment')) });
  assert.equal(await app.logWatcher.refreshNow(), true);
  const open = fs.promises.open;
  t.mock.method(fs.promises, 'open', async (file, ...args) => {
    if (file === app.logWatcher.filePath) throw new Error('busy');
    return open(file, ...args);
  });
  assert.equal(await app.logWatcher.refreshNow(), false);
});

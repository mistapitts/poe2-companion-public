'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { root } = require('./helpers/isolated-env');
const { parsePoe2Item, evaluateItemCraftAndValue } = require('../hub/item-parser');
const { Poe2TradeClient } = require('../hub/trade');
const { openPage, enter, login, logText, levelUp } = require('./helpers/renderer-page');
const { startMainApp } = require('./helpers/main-app');
const { zones } = require('../kb/campaign_zones.json');

const enchant = 'enchant.stat_2954116742';
const sockets = 'explicit.stat_3929993388';
const names = ['Shattering Daze', 'Echoing Thunder'];
const anoints = names.map((name) => 'Allocates ' + name);
const catalog = [
  { id: 'enchant', entries: [{ id: enchant, text: 'Allocates #', option: { options: names.map((text, id) => ({ text, id })) } }] },
  { id: 'explicit', entries: [{ id: sockets, text: 'Allocates # Sinister Jewel sockets' }, { id: 'explicit.life', text: '+# to maximum Life' }] },
];
const amulet = (rarity, mods, base = 'Twisted Amulet') => parsePoe2Item(['Item Class: Amulets', 'Rarity: ' + rarity,
  ...(rarity === 'Rare' ? ['Solar Rosary'] : []), base, '--------', 'Item Level: 72', '--------', ...mods].join('\n'));
function market(item, { outage = false, zero = false } = {}) {
  const client = new Poe2TradeClient(fs.mkdtempSync(path.join(root, 'market-')));
  const searches = [];
  const entries = Array.from({ length: 10 }, (_, i) => ({
    id: 'test' + i,
    item: { frameType: ['Normal', 'Magic', 'Rare'].indexOf(item.rarity), identified: true, itemClass: item.itemClass,
      baseType: item.baseType, ilvl: 72, enchantMods: anoints, explicitMods: [] },
    listing: { indexed: new Date().toISOString(), price: { amount: 10 + i, currency: 'exalted' }, account: { name: 'shop' + i }, fee: 1 },
  }));
  client._fetchJson = async (url, options, controls) => {
    if (url.endsWith('/stats')) {
      if (outage) { outage = false; throw new Error('offline'); }
      return { result: catalog };
    }
    if (url.endsWith('/items')) return { result: [{ id: 'accessory', entries: [{ type: item.baseType }] }] };
    if (url.includes('/fetch/')) return { result: entries };
    assert.match(url, /\/search\/poe2\//);
    controls.onAttempt();
    searches.push(JSON.parse(options.body).query);
    const result = zero && searches.length === 1 ? [] : entries.map((e) => e.id);
    return { id: 'query', total: result.length, result };
  };
  return { client, searches, price: () => client.autoPriceItem(item, { currencyRates: { exaltedConversionVerified: true, divineExaltedRate: 100, rates: [] } }) };
}

test('RC25 both anointments are independent Trade options on Normal, Magic and Rare items', async () => {
  for (const rarity of ['Normal', 'Magic', 'Rare']) {
    const item = amulet(rarity, [...anoints, '+80 to maximum Life']);
    assert.deepEqual(item.mods.map((m) => m.type), ['enchant', 'enchant', 'explicit']);
    if (rarity === 'Magic') item.itemLevel = 48;
    const { price, searches, client } = market(item);
    const result = await price();
    const matched = await client.matchItemMods(item);
    const manual = client.buildTradeQuery({ parsedItem: matched, selectedMods: matched.mods }).query;
    for (const query of [manual, searches[0]]) {
      const options = query.stats.flatMap((g) => g.filters).filter((f) => f.id === enchant);
      assert.deepEqual(options.map((f) => f.value.option), [0, 1]);
    }
    assert.ok(anoints.every((line) => result.includedCriteria.includes(line)));
    assert.equal(result.baseOnlyFallback, false);
    assert.equal(result.noExactModMatches, false);
  }
  const item = amulet('Rare', [anoints[0], ...Array(6).fill('+10 to maximum Life')]);
  assert.equal(evaluateItemCraftAndValue(item).craftHint.explicitCount, 6);
});

test('RC25 Voices keeps its explicit socket count', async () => {
  const jewel = parsePoe2Item('Item Class: Jewels\nRarity: Unique\nVoices\nDiamond\n--------\nItem Level: 82\n--------\nAllocates 3 Sinister Jewel sockets');
  const { client } = market(jewel);
  const matched = await client.matchItemMods(jewel);
  const [mod] = matched.mods;
  assert.equal(mod.type, 'explicit');
  assert.equal(mod.tradeStatId, sockets);
  assert.deepEqual(client.buildTradeQuery({ parsedItem: matched, selectedMods: [{ ...mod, min: 3 }] }).query.stats[0].filters[0].value, { min: 3 });
});

test('RC25 anointment fallback discloses every exclusion, and catalog recovery bypasses a degraded price', async (t) => {
  const item = amulet('Normal', [...anoints, ...Array.from({ length: 7 }, (_, i) => '+' + (i + 5) + ' to Intelligence')]);
  for (const scenario of [{ outage: true }, { zero: true }]) {
    const { price, searches } = market(item, scenario);
    const result = await price();
    assert.equal(result.confidence.level, 'red');
    assert.equal(result.baseOnlyFallback, true);
    assert.equal(result.noExactModMatches, true);
    assert.equal(result.excludedModifiers.length, 9);
    assert.equal(searches.at(-1).stats[0].filters.length, 0);
    if (scenario.outage) {
      assert.ok(result.queryMeta.statCatalogUnavailable);
      const recovered = await price();
      assert.equal(recovered.queryMeta.fromCache, false);
      assert.equal(searches.at(-1).stats[0].filters.length, 2);
      assert.equal(recovered.baseOnlyFallback, false);
    } else {
      assert.match(result.queryMeta.rateLimitNote, /without them/);
      const page = await openPage(t);
      page.evaluate('renderAutoPriceResult(' + JSON.stringify(result) + ', {}, "Standard")');
      const text = page.el('price-auto-disclosure').textContent;
      assert.match(text, /Base price only/);
      assert.match(text, /Checked in this price/);
      assert.match(text, /Not included in this price/);
      assert.match(text, /Allocates Echoing Thunder/);
      assert.match(text, /11 to Intelligence/);
    }
  }
});

test('RC25 plain bases and numeric equipment searches have real checked criteria', async (t) => {
  const page = await openPage(t);
  for (const [item, labels] of [
    [amulet('Normal', [], 'Stellar Amulet'), ['Stellar Amulet']],
    [{ ...amulet('Normal', [], 'Rawhide Belt'), itemClass: 'Belts' }, ['Rawhide Belt']],
    [{ ...amulet('Rare', ['130% increased Physical Damage', 'Adds 20 to 60 Fire Damage'], 'War Bow'), itemClass: 'Bows', pdps: 600, edps: 200 }, ['Physical DPS', 'Elemental DPS']],
    [{ ...amulet('Rare', ['+90 to maximum Energy Shield', '50% increased Armour and Evasion'], 'Iron Crown'),
      itemClass: 'Helmets', energyShield: 400, armour: 500, evasion: 350 }, ['Energy Shield', 'Armour', 'Evasion']],
  ]) {
    const result = await market(item).price();
    assert.equal(result.baseOnlyFallback, false);
    assert.equal(result.noExactModMatches, false);
    assert.deepEqual(result.excludedModifiers, []);
    if (item.rarity === 'Normal') assert.notEqual(result.confidence.level, 'red');
    page.evaluate('renderAutoPriceResult(' + JSON.stringify(result) + ', {}, "Standard")');
    const text = page.el('price-auto-disclosure').textContent;
    for (const label of labels) assert.ok(text.includes(label), text);
    assert.doesNotMatch(text, /Base price only|No item modifiers|Not included/);
  }
});

test('RC25 interactive dismissal checks foreground PID and cancels pending focus on reopen', async (t) => {
  const page = await openPage(t);
  const { app } = page;
  const open = () => page.receive('overlay:open-drawer', { tab: 'guide' });
  const focus = () => app.helper.sent('FOCUS_POE').length;
  app.helper.foreground = '';
  app.helper.replies.FOREGROUND_OWNER = '999999';
  await open();
  await page.click('close-btn');
  await app.sleep(90);
  assert.equal(focus(), 0);
  app.helper.replies.FOREGROUND_OWNER = String(process.pid);
  await open();
  page.el('modal-shell').dispatch('mousedown');
  await app.waitFor(() => focus() === 1, 'backdrop handoff');
  assert.equal(focus(), 1, JSON.stringify(app.helper.commands.slice(-12)));
  const first = app.helper.sent('FOCUS_POE')[0].arg.split('|');
  assert.equal(first[2], String(process.pid));
  await open();
  assert.ok(Number(app.helper.sent('INTERACTIVE_SESSION').at(-1).arg) > Number(first[1]));
  let resume;
  app.helper.replies.FOREGROUND_OWNER = () => new Promise((resolve) => { resume = resolve; });
  await page.click('close-btn');
  await app.waitFor(() => resume, 'pending foreground check');
  assert.ok(resume, JSON.stringify(app.helper.commands.slice(-12)));
  await open();
  resume('shell');
  await app.sleep(95);
  assert.equal(focus(), 1);
  assert.ok(page.evaluate('state.modalOpen'));
  assert.equal(await app.winInput.focusPoe2(Number(first[1])), false);
  assert.equal(focus(), 1);
  app.helper.replies.FOREGROUND_OWNER = 'shell';
  await page.press('close-btn', 'Escape');
  await app.waitFor(() => focus() === 2, 'Escape handoff');
  assert.equal(focus(), 2);
});

test('RC25 portable refresh does not confuse another Run command for this executable', { skip: process.platform !== 'win32' }, async (t) => {
  const old = process.env.PORTABLE_EXECUTABLE_FILE;
  t.after(() => { if (old === undefined) delete process.env.PORTABLE_EXECUTABLE_FILE; else process.env.PORTABLE_EXECUTABLE_FILE = old; });
  process.env.PORTABLE_EXECUTABLE_FILE = path.join(root, 'Companion.exe');
  const app = await startMainApp(t);
  await app.invoke('overlay:save-client-config', { autoStartWithPoe2: true });
  for (const args of [[], ['--other'], ['--autostart', '--other']]) {
    const before = app.loginSettings.length;
    app.electronApp.getLoginItemSettings = ({ path }) => ({ openAtLogin: false, launchItems: [{ executablePath: path, args, enabled: true }] });
    await app.invoke('overlay:save-client-config', { autoStartWithPoe2: true });
    assert.equal(app.loginSettings.length, before + 1);
    assert.deepEqual(app.loginSettings.at(-1).args, ['--autostart']);
  }
});

test('RC25 all campaign drop references resolve, including both Heart zones, both relics and all four islands', async (t) => {
  const page = await openPage(t, { clientLog: logText(login(), enter('Utzaal'), levelUp('Hero', 42)) });
  const rewards = new Set(zones.flatMap((z) => z.rewards || []).filter((r) => r.permanent).map((r) => r.id));
  const drops = zones.flatMap((z) => z.questDrops || []);
  for (const drop of drops) {
    assert.ok(drop.item && drop.instructions);
    for (const id of [drop.rewardId, drop.pickupId]) if (id) assert.ok(rewards.has(id), drop.item);
  }
  for (const id of rewards) {
    if (/^a[1-6]_/.test(id)) assert.ok(drops.some((d) => d.rewardId === id || d.pickupId === id), id);
  }
  const check = (name, ...terms) => {
    const z = zones.find((zone) => zone.name === name);
    const html = page.evaluate('POE2_GUIDE.renderQuestDrops(' + JSON.stringify(z) + ', {}, {})');
    for (const term of terms) assert.ok(html.includes(term), name + ' ' + term);
  };
  for (const zone of ['Utzaal', 'Aggorat']) check(zone, 'Sacrificial Heart', 'Sacrificial Altar in Aggorat', '+2 Weapon Set Passive');
  for (const zone of ['Keth', 'The Bone Pits']) check(zone, 'Sun Clan Relic', 'Kabala Clan Relic', 'Valley of the Titans', 'Ancient Vows', 'Charm Charges');
  check('Ogham Farmlands', 'Lute', 'Clearfell Encampment', '+2');
  check('Ogham Village', 'Tools', 'Renly', 'Salvage Bench');
  check('Apex of Filth', 'Mushrooms', 'Cauldron Keeper', 'Temple Door Idol');
  check('The Venom Crypts', 'Venom Vial', 'Servi', 'Venom Draught');
  check('The Molten Vault', 'Hammer of Kamasa', 'Oswald', 'Bench');
  check("Jiquani's Sanctum", 'Medium Soul Core', 'Large Soul Core', 'Jungle Ruins');
  for (const zone of ['Isle of Kin', 'Kedge Bay', 'Shrike Island', 'Whakapanu Island']) check(zone, 'Map Piece', 'Dannig', 'Kingsmarch');
  check('Kingsmarch', 'Verisium Spikes', 'Journey’s End', 'Mist-shrouded Tome', 'Tujen');
  check('The Hideaway', 'Mysterious Vial', 'Elwynian', 'Veronica', 'Book of Specialisation');
  check('Halls of the Dead', 'Blank Tattoos', 'Silver Coin', 'Navali');
  check('The Cisterns', 'Mysterious Vial', 'Elwynian', '+5%');
  check('The Grand Arena', 'Veronica', 'The Hideaway', '+2');
  check('Blighted Crypt', 'Gemcrust Skull', '+40');
  check("Oriana's Dream", 'Book of Specialisation', '+2');
  check('Nexus of Nightmare', 'Doryani', 'Ziggurat Refuge', '+2');
  assert.match(page.el('zone-widget-body').textContent, /Sacrificial Heart/);
  await page.evaluate("patchCharProgressAtomic('hero', { manualToggle: { rewardId: 'a3_sacrificial_sp', checked: true } })");
  page.evaluate('renderZoneGuideWidget()');
  assert.match(page.el('zone-widget-body').textContent, /Done · Sacrificial Heart/);
});

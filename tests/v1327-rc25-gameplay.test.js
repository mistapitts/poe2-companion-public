'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { root } = require('./helpers/isolated-env');
const { parsePoe2Item, evaluateItemCraftAndValue } = require('../hub/item-parser');
const { Poe2TradeClient } = require('../hub/trade');
const { openPage, enter, login, logText, levelUp } = require('./helpers/renderer-page');
const { look, startMainApp } = require('./helpers/main-app');
const { zones } = require('../kb/campaign_zones.json');

const enchant = 'enchant.stat_2954116742';
const sockets = 'explicit.stat_3929993388';
const names = ['Shattering Daze', 'Echoing Thunder'];
const anoints = names.map((name) => 'Allocates ' + name);
const catalog = [
  ...['enchant', 'explicit'].map(type => ({ id: type, entries: anoints.map((text, i) =>
    ({ id: type + '.stat_2954116742|' + [64415, 5703][i], text })) })),
  { id: 'implicit', entries: [{ id: 'implicit.fire', text: '+#% to Fire Resistance' }] },
  { id: 'explicit', entries: [{ id: 'explicit.rarity', text: '#% increased Rarity of Items found' }, { id: sockets, text: 'Allocates # Sinister Jewel sockets' }, { id: 'explicit.life', text: '+# to maximum Life' }] },
];
const amulet = (rarity, mods, base = 'Twisted Amulet') => parsePoe2Item(['Item Class: Amulets', 'Rarity: ' + rarity,
  ...(rarity === 'Rare' ? ['Solar Rosary'] : []), base, '--------', 'Item Level: 72', '--------', ...mods].join('\n'));
function market(item, { outage = false, zero = false, sparse = false } = {}) {
  const client = new Poe2TradeClient(fs.mkdtempSync(path.join(root, 'market-')));
  const searches = [];
  const fetchedIds = [];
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
    if (url.includes('/fetch/')) {
      const ids = url.split('/fetch/')[1].split('?')[0].split(',');
      fetchedIds.push(ids);
      assert.ok(ids.length <= 10);
      return { result: entries.filter(row => ids.includes(row.id)) };
    }
    assert.match(url, /\/search\/poe2\//);
    controls?.onAttempt?.();
    searches.push(JSON.parse(options.body).query);
    const result = entries.slice(0, searches.length === 1 && zero ? 0 : searches.length === 1 && sparse ? Number(sparse) : entries.length).map((e) => e.id);
    return { id: 'query', total: result.length, result };
  };
  return { client, searches, entries, fetchedIds, price: () => client.autoPriceItem(item, { currencyRates: { exaltedConversionVerified: true, divineExaltedRate: 100, rates: [] } }) };
}

test('RC25 both anointments are independent named Trade stats on Normal, Magic and Rare items', async () => {
  for (const rarity of ['Normal', 'Magic', 'Rare']) {
    const item = amulet(rarity, [...anoints, '+80 to maximum Life']);
    assert.deepEqual(item.mods.map((m) => m.type), ['enchant', 'enchant', 'explicit']);
    if (rarity === 'Magic') item.itemLevel = 48;
    const { price, searches, client } = market(item);
    const result = await price();
    const matched = await client.matchItemMods(item);
    const manual = client.buildTradeQuery({ parsedItem: matched, selectedMods: matched.mods }).query;
    for (const query of [manual, searches[0]]) {
      const ids = query.stats.flatMap((g) => g.filters).map(f => f.id).filter(id => id.startsWith(enchant));
      assert.deepEqual(ids, [enchant + '|64415', enchant + '|5703']);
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

test('missing and recovered catalogs disclose the actual first search, without an anointment fallback', async (t) => {
  const item = amulet('Normal', [...anoints, ...Array.from({ length: 7 }, (_, i) => '+' + (i + 5) + ' to Intelligence')]);
  const recovering = market(item, { outage: true });
  const degraded = await recovering.price();
  assert.equal(recovering.searches.length, 1);
  assert.equal(degraded.queryMeta.statCatalogUnavailable, true);
  assert.ok(degraded.notIncludedInPrice.some(line => line.includes(anoints[1])));
  const recovered = await recovering.price();
  assert.equal(recovered.queryMeta.fromCache, false);
  assert.equal(recovered.queryMeta.statCatalogUnavailable, false);
  assert.equal(recovering.searches.length, 2, 'One new explicit appraisal after the unavailable catalog');
  assert.ok(recovering.searches.at(-1).stats.flatMap(g => g.filters).some(f => f.id === enchant + '|5703'));

  const empty = market(item, { zero: true });
  const result = await empty.price();
  assert.equal(empty.searches.length, 1);
  assert.equal(empty.fetchedIds.length, 0);
  assert.equal(result.confidence.level, 'red');
  assert.equal(result.available, false);
  assert.ok(result.notIncludedInPrice.some(line => line.includes('11 to Intelligence')));
  const page = await openPage(t);
  page.evaluate('renderAutoPriceResult(' + JSON.stringify(result) + ', {}, "Standard")');
  assert.match(page.el('price-auto-disclosure').textContent, /Not priced/);
  assert.match(page.el('price-auto-disclosure').textContent, /11 to Intelligence/);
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
  look(app.windows[0]).isFocused = () => true;
  await open();
  // Production must ignore synthetic backdrop clicks and never focus a
  // game behind another window, even when the click lies in its rectangle.
  app.helper.underPoint = 'poe2';
  page.el('modal-shell').dispatch('mousedown');
  await page.idle();
  assert.equal(focus(),0);
  assert.equal(page.evaluate('state.modalOpen'),true);
  assert.deepEqual(app.helper.sent('POE_UNDER_POINT'),[]);
  const win = look(app.windows[0]);
  const closedByBackdrop = () => app.messages.filter(m => m.channel === 'overlay:force-close-modal' && m.payload?.backdrop).length;
  app.cursor = {x:120,y:120};
  app.toScreenPoint = ({x,y}) => ({x:x*1.5,y:y*1.5});
  app.helper.replies.POE_WINDOW = '0,0,640,480,0';
  app.helper.underPoint = 'other';
  page.el('modal-shell').dispatch('mousedown',{isTrusted:true});
  await app.waitFor(() => app.helper.sent('LOWER_OVERLAY_BEHIND_FG').length,'panel makes room');
  await app.sleep(20);
  assert.equal(app.helper.sent('POE_UNDER_POINT').at(-1).arg,`180 180 ${process.pid}`);
  assert.deepEqual([win.onTop,win.ignoresMouse],[false,false],'behind the other app, but still clickable');
  assert.equal(page.evaluate('state.modalOpen'),true);
  assert.equal(focus(),0);
  assert.equal(closedByBackdrop(),0);

  // One click with nothing between the panel and the game closes it, with the
  // blur and focus events that this handoff itself causes, right after opening.
  await page.click('close-btn');
  await app.sleep(90);
  await open();
  app.helper.underPoint = 'poe2';
  const earlier = focus();
  app.helper.replies.FOCUS_POE = () => {
    app.helper.foreground = 'Path of Exile 2';
    app.helper.replies.FOREGROUND_OWNER = 'game';
    win.isFocused = () => false;
    win.emit('blur');
    app.helper.emit('EVENT|FOREGROUND|');
    return 'focused';
  };
  page.el('modal-shell').dispatch('mousedown',{isTrusted:true});
  await app.waitFor(closedByBackdrop,'one backdrop click closes the panel');
  await app.sleep(130);
  assert.equal(focus(),earlier + 1);
  assert.equal(closedByBackdrop(),1);
  assert.equal(page.evaluate('state.modalOpen'),false);
  assert.deepEqual([win.visible,win.onTop,win.ignoresMouse],[true,true,true],'the HUD is back over the game and lets its clicks through');
  app.helper.replies.FOCUS_POE = 'focused';
  app.helper.replies.FOREGROUND_OWNER = String(process.pid);
  win.isFocused = () => true;
  const focusBefore = focus();

  // Explicit X/Escape from a game-origin overlay still uses the existing
  // native owner and generation guards, unlike a geometry-only backdrop.
  const openFromGame = async () => {
    app.helper.foreground = 'Path of Exile 2';
    await app.pollFocus();
    await open();
    app.helper.foreground = 'PoE2 Companion';
  };
  await openFromGame();
  const firstSession = Number(app.helper.sent('INTERACTIVE_SESSION').at(-1).arg);
  let resume;
  app.helper.replies.FOREGROUND_OWNER = () => new Promise(resolve => { resume = resolve; });
  await page.click('close-btn');
  await app.waitFor(() => resume,'pending foreground check');
  await openFromGame();
  resume('shell');
  await app.sleep(95);
  assert.equal(focus(),focusBefore);
  assert.ok(page.evaluate('state.modalOpen'));
  assert.ok(Number(app.helper.sent('INTERACTIVE_SESSION').at(-1).arg) > firstSession);
  assert.equal(await app.winInput.focusPoe2(firstSession),false);
  app.helper.replies.FOREGROUND_OWNER = 'shell';
  await page.press('close-btn','Escape');
  await app.waitFor(() => focus() > focusBefore,'Escape handoff');
  assert.equal(app.helper.sent('FOCUS_POE')[0].arg.split('|')[2],String(process.pid));

});

test('RC25 portable refresh does not confuse another Run command for this executable', { skip: process.platform !== 'win32' }, async (t) => {
  const old = process.env.PORTABLE_EXECUTABLE_FILE;
  t.after(() => { if (old === undefined) delete process.env.PORTABLE_EXECUTABLE_FILE; else process.env.PORTABLE_EXECUTABLE_FILE = old; });
  process.env.PORTABLE_EXECUTABLE_FILE = path.join(root, 'Companion.exe');
  const app = await startMainApp(t);
  await app.invoke('overlay:save-client-config', { autoStartWithPoe2: true });
  for (const enabled of [true, false]) for (const args of [[], ['--other'], ['--autostart', '--other']]) {
    const before = app.loginSettings.length;
    app.electronApp.getLoginItemSettings = ({ path }) => ({ openAtLogin: false, launchItems: [{ executablePath: path, args, enabled }] });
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
    if (drop.rewardId) assert.ok(rewards.has(drop.rewardId), drop.item);
    if (drop.pickupId) assert.ok(rewards.has(drop.pickupId) || zones.some(z => z.rewards?.some(r => r.pickup && r.id === drop.pickupId)), drop.item);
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

test('RC26 named allocations require an exact match in the correct stat group and Voices bounds are editable', async (t) => {
  const jewel = name => parsePoe2Item(['Item Class: Jewels', 'Rarity: Unique', name, 'Diamond', '--------',
    'Item Level: 82', '--------', ...(name === 'Voices' ? ['Allocates 4 Sinister Jewel sockets'] :
      ['Allocates  SHATTERING  Daze', anoints[1], 'Allocates Echoing'])].join('\n'));
  const { client } = market(jewel('Megalomaniac'));
  const mega = await client.matchItemMods(jewel('Megalomaniac'));
  assert.deepEqual(mega.mods.map(m => m.tradeStatId), ['explicit.stat_2954116742|64415', 'explicit.stat_2954116742|5703', null]);
  const tagged = await client.matchItemMods(amulet('Rare', [anoints[0] + ' (explicit)']));
  assert.equal(tagged.mods[0].tradeStatId, mega.mods[0].tradeStatId);
  const voices = await client.matchItemMods(jewel('Voices'));
  const page = await openPage(t);
  page.evaluate('renderItemMods(' + JSON.stringify(voices) + ')');
  const list = page.el('price-mods-list');
  const exact = client.buildTradeQuery({ parsedItem: voices, selectedMods: voices.mods });
  assert.deepEqual(exact.query.stats[0].filters[0].value, { min: 4, max: 4 });
  const bounds = ['min', 'max'].map(key => list.querySelector('.mod-' + key).value);
  assert.deepEqual(bounds, ['4', '4']);
  assert.equal(list.querySelector('input[type="checkbox"]').checked, true);
  for (const [min, max] of [bounds, ['3', '5']]) {
    const query = client.buildTradeQuery({ parsedItem: voices, selectedMods: [{ ...voices.mods[0], min, max }] });
    assert.deepEqual(query.query.stats[0].filters[0].value, { min: +min, max: +max });
  }
});

test('single anoints are excluded from the baseline and checked only on a separate explicit request', async () => {
  const item = amulet('Rare', [anoints[0], '+100 to maximum Life'], 'Gold Amulet');
  const marketFixture = market(item);
  for (const row of marketFixture.entries) {
    row.item.explicitMods = ['+100 to maximum Life'];
    row.item.enchantMods = [anoints[0]];
    row.listing.price.amount = 44;
  }
  const result = await marketFixture.price();
  assert.equal(marketFixture.searches.length, 1);
  assert.equal(marketFixture.fetchedIds.length, 1);
  assert.ok(result.excludedAnoints.includes(anoints[0]));
  assert.ok(marketFixture.searches[0].stats.flatMap(g => g.filters).every(f => !f.id.startsWith(enchant)));
  const inspected = await marketFixture.client.checkAnointAutoPrice(item, { notable: names[0] });
  assert.equal(inspected.applied, true);
  assert.equal(inspected.band.fairMarketEx, 44);
  assert.equal(marketFixture.searches.length, 2);
  assert.equal(marketFixture.fetchedIds.length, 2);
  assert.ok(marketFixture.searches[1].stats.flatMap(g => g.filters).some(f => f.id === enchant + '|64415'));
  marketFixture.entries.forEach(row => { row.item.enchantMods = [anoints[1]]; });
  const replaced = await marketFixture.client.checkAnointAutoPrice(item, { notable: names[0] });
  assert.equal(replaced.applied, false, 'A different anoint must not satisfy the named check');
  assert.equal(replaced.sampleSize, 0);
  assert.equal(marketFixture.searches.length, 3);
  assert.equal(marketFixture.fetchedIds.length, 3);
});

test('a missing catalog gives an honest sample, then exact corrupted implicit and aggregate minima recover', async (t) => {
  const ring = (mods, corrupted = false) => ({ ...amulet('Rare', mods, 'Ruby Ring'), itemClass: 'Rings', corrupted });
  const item = ring(['+25% to Fire Resistance (implicit)'], true);
  const { price, searches, entries } = market(item, { outage: true });
  for (const entry of entries) {
    Object.assign(entry.item, { corrupted: true, implicitMods: ['+25% to Fire Resistance'] });
    entry.listing.price.amount = 20;
  }
  const degraded = await price();
  assert.equal(degraded.queryMeta.statCatalogUnavailable, true);
  assert.equal(degraded.queryMeta.fromCache, false);
  assert.equal(searches.length, 1);
  for (const entry of entries) entry.listing.price.amount = 111;
  const recovered = await price();
  assert.equal(recovered.queryMeta.statCatalogUnavailable, false);
  assert.equal(recovered.queryMeta.fromCache, false);
  assert.equal(searches.length, 2);
  assert.ok(searches.at(-1).stats.flatMap(g => g.filters).some(f => f.id === 'implicit.fire'));
  assert.equal(recovered.band.fairMarketEx, 111);
  assert.ok(recovered.comparables.length > 0 && recovered.comparables.every(row => row.priceEx === 111));

  const unsupported = await market(ring(['+1 to Maximum Power Charges (implicit)'], true)).price();
  assert.ok(unsupported.notIncludedInPrice.includes('+1 to Maximum Power Charges'));
  const rarity = market(ring([17, 18].map(n => n + '% increased Rarity of Items found')));
  await rarity.price();
  const bounds = rarity.searches[0].stats.flatMap(group => group.filters).filter(f => f.id === 'explicit.rarity');
  assert.equal(bounds.length, 1);
  assert.ok(bounds[0].value.min > 18 && bounds[0].value.min <= 35);
  const page = await openPage(t);
  const down = market(ring(['+70 to maximum Life']), { outage: true });
  for (const e of down.entries) e.listing.price.currency = 'divine';
  const unavailable = await down.client.autoPriceItem(ring(['+70 to maximum Life']), { currencyRates: {} });
  page.evaluate('renderAutoPriceResult(' + JSON.stringify(unavailable) + ', {}, "Standard")');
  assert.match(page.el('price-auto-disclosure').textContent, /Listings matched.*conversion/);
});

test('RC26 a fast Trade action waits for verified ownership and binds foreground to the popup session', async t => {
  const { TradeBrowserManager } = require('../overlay/trade-browser');
  const { helper, winInput } = await startMainApp(t);
  const manager = new TradeBrowserManager({ winInput });
  helper.replies.CLOSE_BROWSER_HWND = 'closed';
  for (const [owner, reopened, expected] of [['4242', false, true], [String(process.pid), false, true],
    ['999999', false, false], [String(process.pid), true, false], ['shell', false, false]]) {
    helper.foreground = owner === '4242' ? 'Trade - Path of Exile' : 'PoE2 Companion';
    helper.replies.FOREGROUND_OWNER = owner;
    winInput.setInteractiveSession(7);
    const before = helper.sent('FOCUS_POE').length;
    const popup = manager.activePopup = { mode: 'external', session: 7, pid: 4242, openedAt: Date.now() };
    helper.replies.LIST_BROWSER_WINDOWS_DETAILED = '12345:4242:' + Buffer.from('Trade - Path of Exile').toString('base64');
    popup.capture = manager._captureNewBrowserHwnd(new Set(), popup);
    const closed = manager.handleTradeActionDetected();
    if (reopened) winInput.setInteractiveSession(8);
    assert.equal(await closed, true);
    assert.equal(helper.sent('CLOSE_BROWSER_HWND').at(-1).arg, '12345;4242');
    assert.equal(helper.sent('FOCUS_POE').length - before, Number(expected));
    if (expected) assert.deepEqual(helper.sent('FOCUS_POE').at(-1).arg.split('|').slice(1),
      owner === '4242' ? ['7', owner, '12345'] : ['7', owner]);
  }
});

test('RC26 tray Settings preserves the previous application and older helpers use title fallback', async t => {
  const page = await openPage(t);
  const { app } = page;
  app.helper.foreground = 'Notepad';
  app.helper.replies.FOREGROUND_OWNER = '999999';
  await app.trayMenu.find(item => item.label === 'Settings').click();
  await page.idle();
  app.helper.replies.FOREGROUND_OWNER = String(process.pid);
  await page.click('close-btn');
  await app.sleep(100);
  assert.equal(app.helper.sent('FOCUS_POE').length, 0);
  app.helper.foreground = 'PoE2 Companion';
  app.helper.replies.INTERACTIVE_SESSION = 'unknown';
  app.helper.replies.FOREGROUND_OWNER = 'unknown';
  await page.receive('overlay:open-drawer', { tab: 'guide' });
  await page.click('close-btn');
  await app.sleep(100);
  assert.equal(app.helper.sent('FOCUS_POE').length,0,'an older helper cannot return a panel opened outside the game');
  app.helper.foreground = 'Path of Exile 2';
  await app.pollFocus();
  await page.receive('overlay:open-drawer', { tab: 'guide' });
  app.helper.foreground = 'PoE2 Companion';
  await page.click('close-btn');
  await app.waitFor(() => app.helper.sent('FOCUS_POE').length, 'legacy return for a game-origin panel');
  assert.match(app.helper.sent('FOCUS_POE')[0].arg, /^\d+$/);
});

test('RC26 portable registration uses the Run command spelling when Electron omits switches', async t => {
  const old = process.env.PORTABLE_EXECUTABLE_FILE;
  t.after(() => { if (old === undefined) delete process.env.PORTABLE_EXECUTABLE_FILE; else process.env.PORTABLE_EXECUTABLE_FILE = old; });
  const stored = path.join(root, 'Companion.exe');
  process.env.PORTABLE_EXECUTABLE_FILE = stored.toUpperCase();
  const app = await startMainApp(t);
  await app.invoke('overlay:save-client-config', { autoStartWithPoe2: true });
  const before = app.loginSettings.length;
  app.electronApp.getLoginItemSettings = ({ path, args }) => ({
    openAtLogin: path === stored && args.join() === '--autostart',
    launchItems: [{ executablePath: stored, args: [], enabled: false }],
  });
  await app.invoke('overlay:save-client-config', { autoStartWithPoe2: true });
  assert.equal(app.loginSettings.length, before);
});

test('RC26 Guide data, rendered tabs, tooltips and Zone HUD contain only player copy', async t => {
  const data = require('../kb/campaign_zones.json');
  const internal = /needs? confirmation|unconfirmed|unverified|disputed|do not count|resolved from placeholder|check whether the journal|sources disagree|archetype\s*\(|not yet verified|being verified/i;
  assert.doesNotMatch(JSON.stringify(data), internal);
  const page = await openPage(t, { clientLog: logText(login(), enter('Kingsmarch'), levelUp('Hero', 44)) });
  page.evaluate('window.guideFixture = ' + JSON.stringify(data));
  for (const tab of ['zones', 'bosses', 'buffs', 'runes', 'trials', 'verisium']) {
    const rendered = page.evaluate('(() => { const el = document.createElement("div"); ' +
      'POE2_GUIDE.renderPoE2GuideTab({containerEl: el, allZones: guideFixture.zones, extraBosses: guideFixture.extraBosses, ' +
      'sourceDirectory: guideFixture.sourceDirectory, subTab: "' + tab + '"}); ' +
      'return el.textContent + Array.from(el.querySelectorAll("[title]"), x => x.title).join(" "); })()');
    assert.ok(rendered.length > 100, tab);
    assert.doesNotMatch(rendered, internal);
  }
  for (let i = 0; i < zones.length; i++) {
    const text = page.evaluate('(() => { state.currentZoneGuide = guideFixture.zones[' + i + ']; state.currentZone = state.currentZoneGuide.name; ' +
      'renderZoneGuideWidget(); return $("zone-widget-body").textContent; })()');
    assert.doesNotMatch(text, internal, zones[i].name);
  }
});

test('scarce exact double-anointment samples do not replace missing matches with cheaper unallocated listings', async () => {
  for (const count of [1, 4]) {
    const item = amulet('Rare', [...anoints, '+100 to maximum Life']);
    const { entries, searches, fetchedIds, price } = market(item);
    entries.forEach((row, i) => {
      row.listing.price.amount = i < count ? 500 + i * 5 : 20 + i;
      row.item.explicitMods = ['+100 to maximum Life'];
      row.item.enchantMods = i < count ? [anoints[1]] : [];
    });
    const result = await price();
    assert.equal(searches.length, 1);
    assert.equal(fetchedIds.length, 1);
    assert.equal(result.confidence.sampleSize, count);
    assert.equal(result.confidence.level, 'red');
    assert.ok(result.comparables.every(row => row.priceEx >= 500));
    if (count < 3) assert.equal(result.band.fairMarketEx, null);
    else assert.ok(result.band.fairMarketEx >= 500);
  }
});

test('RC27 Shopper uses the allocation for the item type and flags unknown notables', async () => {
  const { buildUpgradeTradeQuery } = require('../hub/pob-parser');
  const { client } = market(amulet('Rare', anoints));
  const statsIndex = await client._ensureStatsIndex({});
  const parsed = await client.matchItemMods(amulet('Rare', ['Anointed: ' + anoints[0]]));
  assert.equal(parsed.mods[0].tradeStatId, enchant + '|64415');
  for (const [opts, type] of [[{ category: 'accessory.amulet' }, 'enchant'], [{ category: 'jewel' }, 'explicit'],
    [{ uniqueName: 'Megalomaniac' }, 'explicit']]) {
    for (const label of [anoints[0], anoints[0] + ' (enchant)', 'Anointed: ' + anoints[0]]) {
      const result = buildUpgradeTradeQuery({ ...opts, statsIndex, targetMods: [label], targetStats: [anoints[1]] });
      assert.deepEqual(result.query.stats[0].filters.map(f => f.id), [64415, 5703].map(n => type + '.stat_2954116742|' + n));
      assert.deepEqual(result.unresolvedTargetMods, []);
    }
    const missing = buildUpgradeTradeQuery({ ...opts, statsIndex, targetMods: ['Allocates Echoing'] });
    assert.deepEqual(missing.unresolvedTargetMods, ['Allocates Echoing']);
  }
});

test('RC27 Voices prices require the right socket variant even on a row without a base', async () => {
  const { CurrencyRatesClient } = require('../hub/currency');
  const client = new CurrencyRatesClient(root);
  const row = { name: 'Voices', variant: '3 Sinister Sockets', divineValue: 2 };
  client.getCategory = async () => ({ rates: [row] });
  const lookup = count => client.lookupItem('Standard', 'Voices', 'Jewels', null, 'Unique', 'Diamond', { sinisterSockets: count });
  for (const baseType of ['', 'Diamond']) {
    row.baseType = baseType;
    assert.equal(await lookup(4), null);
    assert.equal((await lookup(3)).divineValue, 2);
  }
});

test('RC27 corrupted items without comparable listings do not blame conversion', async t => {
  const item = { ...amulet('Rare', ['+70 to maximum Life']), corrupted: true };
  const { entries, price } = market(item);
  for (const entry of entries) Object.assign(entry.item, { corrupted: true, twiceCorrupted: true });
  const page = await openPage(t);
  page.evaluate('renderAutoPriceResult(' + JSON.stringify(await price()) + ', {}, "Standard")');
  const text = page.el('price-auto-disclosure').textContent;
  assert.match(text, /modification state/);
  assert.doesNotMatch(text, /conversion/);
});

test('RC27 Ancient Vows is one permanent reward and the guide uses player wording', async t => {
  const page = await openPage(t);
  const html = page.evaluate("(() => { const el = document.createElement('div'); POE2_GUIDE.renderPoE2GuideTab({ containerEl: el, allZones: state.allCampaignZones, subTab: 'buffs', charProgress: { checkedRewards: ['a2_titan_altar', 'a2_sun_relic', 'a2_kabala_relic'] } }); return el.textContent; })()");
  assert.match(html, /Collected: 1 \/ 30/);
  assert.doesNotMatch(html, /Sun Clan Relic \(Drop\)|Kabala Clan Relic \(Random Drop\)/);
  const copy = fs.readFileSync(path.join(__dirname, '../kb/poe2_campaign_buffs.md'), 'utf8');
  assert.doesNotMatch(copy + JSON.stringify(zones), /tileset|should be verified in-game|Path of Building 2 does not count/i);
});

test('RC27 all tray drawers respect other apps and the hidden menu owner', async t => {
  const page = await openPage(t);
  const { app } = page;
  for (const label of [/^Open PoE2/, /^Build Advisor/, /^Ask AI/, /^AI Provider/, /^Settings/, /^Price Check/]) {
    app.helper.foreground = 'Notepad';
    app.helper.replies.FOREGROUND_OWNER = label.test('Settings') ? String(process.pid) : '999999';
    await app.trayMenu.find(row => label.test(row.label)).click();
    await page.idle();
    app.helper.replies.FOREGROUND_OWNER = String(process.pid);
    await page.click('close-btn');
    await app.sleep(90);
    assert.equal(app.helper.sent('FOCUS_POE').length, 0, String(label));
  }
});

test('RC27 in-game hotkeys and legacy game titles restore focus after tray use', async t => {
  for (const legacy of [false, true]) {
    const page = await openPage(t);
    const { app } = page;
    app.helper.foreground = legacy ? 'Path of Exile 2' : 'Notepad';
    app.helper.replies.FOREGROUND_OWNER = legacy ? 'unknown' : '999999';
    if (legacy) app.helper.replies.INTERACTIVE_SESSION = 'unknown';
    await app.trayMenu.find(row => row.label === 'Settings').click();
    await page.idle();
    if (!legacy) {
      app.helper.foreground = 'Path of Exile 2';
      await app.pollFocus();
      await app.hotkeys.get('Alt+H')();
      await page.idle();
      app.helper.replies.FOREGROUND_OWNER = String(process.pid);
    }
    app.helper.foreground = 'PoE2 Companion';
    await page.click('close-btn');
    await app.waitFor(() => app.helper.sent('FOCUS_POE').length, 'focus after tray');
  }
});

test('RC27 Trade survives drawer close, verifies the current title and supports three-field tickets', async t => {
  const { TradeBrowserManager } = require('../overlay/trade-browser');
  const { helper, winInput } = await startMainApp(t);
  const manager = new TradeBrowserManager({ winInput });
  helper.replies.FOREGROUND_OWNER = '4242';
  helper.replies.CLOSE_BROWSER_HWND = 'closed';
  helper.replies.FOCUS_POE = arg => arg.split('|').length === 3 ? 'focused' : 'stale';
  for (const onTrade of [false, true]) {
    winInput.setInteractiveSession(7);
    manager.activePopup = { mode: 'external', hwnd: '12345', pid: 4242, session: 7, ownershipVerified: true, openedAt: Date.now() };
    winInput.setInteractiveSession(8, false);
    helper.foreground = onTrade ? 'Trade - Path of Exile' : 'Personal notes - Firefox';
    helper.replies.LIST_BROWSER_WINDOWS_DETAILED = '12345:4242:' + Buffer.from(helper.foreground).toString('base64');
    await manager.handleTradeActionDetected();
    const sent = helper.sent('FOCUS_POE');
    if (onTrade) assert.deepEqual(sent.at(-1).arg.split('|').slice(1), ['8', '4242']);
    else assert.equal(sent.length, 0);
  }
});

test('Voices socket text and split bounds constrain queries and fetched listings', async () => {
  const { buildUpgradeTradeQuery } = require('../hub/pob-parser');
  const { client } = market(amulet('Rare', anoints));
  const statsIndex = await client._ensureStatsIndex({});
  const template = 'Allocates # Sinister Jewel sockets';
  for (const [targetMods, targetStats] of [[[{ template, text: template.replace('#', 4), min: null, max: null }], []], [[{ text: template.replace('#', 4) }], []], [[{ template, max: 4 }], [{ template, min: 4 }]]]) {
    const { query } = buildUpgradeTradeQuery({ uniqueName: 'Voices', statsIndex, targetMods, targetStats });
    assert.deepEqual(query.stats[0].filters, [{ id: sockets, value: { min: 4, max: 4 }, disabled: false }]);
    const entries = [3, 4, 5].map(n => uniqueRow(n, { explicitMods: [template.replace('#', n)] }));
    assert.deepEqual(client._mapFetchedUpgradeEntries(entries, { baseQuery: query }).map(r => r.id), [entries[1].id]);
  }
});

test('A foil row cannot hide an ordinary Voices quote without a base', async () => {
  const client = new (require('../hub/currency').CurrencyRatesClient)(root);
  const row = { name: 'Voices', variant: '3 Sinister Sockets', divineValue: 2 };
  client.getCategory = async () => ({ rates: [{ ...row, baseType: 'Diamond', foil: true, variant: 'Foil 3 Sinister Sockets', divineValue: 9 }, row] });
  assert.equal((await client.lookupItem('Standard', 'Voices', 'Jewels', null, 'Unique', 'Diamond', { sinisterSockets: 3 })).divineValue, 2);
});

test('One surviving anointment stays unpriced; the automatic estimate never retries', async () => {
  const { searches, entries, fetchedIds, price } = market(amulet('Rare', [...anoints, '+100 to maximum Life']));
  entries.forEach((row, i) => {
    row.item.explicitMods = ['+100 to maximum Life'];
    if (i > 0) row.item.enchantMods = [];
  });
  const quote = await price();
  assert.equal(searches.length, 1);
  assert.equal(fetchedIds.length, 1);
  assert.equal(quote.confidence.sampleSize, 1);
  assert.equal(quote.band.fairMarketEx, null);
});

test('Price Check distinguishes unknown upgrade prices from a state mismatch', async t => {
  const page = await openPage(t);
  const { debiasAndPriceComparables } = require('../hub/rare-auto-pricer');
  const item = { rarity: 'Rare', itemClass: 'Body Armours', baseType: 'Corvus Mantle', quality: 0, mods: [] };
  const listings = [{ id: 'one', item: { ...item, quality: 20 }, amount: 10, currency: 'exalted', isInstantBuyout: true }];
  const result = debiasAndPriceComparables(item, listings, { currencyRates: { exaltedConversionVerified: true }, queryMeta: { totalFound: 1 } });
  assert.doesNotMatch(result.confidence.reason, /normalization|parity/);
  page.evaluate('renderAutoPriceResult(' + JSON.stringify(result) + ', {}, "Standard")');
  assert.match(page.el('price-auto-disclosure').textContent, /quality or runes/);
});

test('Connected Zones shows both Ancient Vows pickups', async t => {
  const page = await openPage(t);
  for (const [name, relic] of [['Mastodon Badlands', 'Sun Clan Relic'], ['The Lost City', 'Kabala Clan Relic']]) {
    await page.receive('overlay:zone-changed', { zone: name });
    page.evaluate('state.showConnectedZones = true; renderZoneGuideWidget()');
    assert.ok(page.text('zone-widget-body').includes(relic));
  }
});

test('Title-only hotkeys and a game behind the tray menu allow focus return', async t => {
  for (const hotkey of [true, false]) {
    const page = await openPage(t);
    const { app } = page;
    app.helper.foreground = hotkey ? 'Notepad' : 'Path of Exile 2';
    app.helper.replies.FOREGROUND_OWNER = String(process.pid);
    await app.trayMenu.find(row => row.label === 'Settings').click();
    await page.idle();
    if (hotkey) {
      app.helper.foreground = 'Path of Exile 2';
      app.helper.replies.POE_FOREGROUND_ID = '';
      await app.hotkeys.get('Alt+H')();
      await page.idle();
    }
    app.helper.foreground = 'PoE2 Companion';
    await page.click('close-btn');
    await app.waitFor(() => app.helper.sent('FOCUS_POE').length, 'return to game');
  }
});

test('Embedded and slow external Trade close without focusing over a newer drawer', async () => {
  const { TradeBrowserManager } = require('../overlay/trade-browser');
  const { EventEmitter } = require('node:events');
  let focus = 0;
  const winInput = { focusSession: 1, lastOpenedSession: 1, focusPoe2: async () => { focus++; },
    getActiveWindowTitle: async () => 'PoE2 Companion', closeBrowserWindowHandle: async () => true,
    listBrowserWindowHandles: async () => { throw new Error('not available'); } };
  const child = Object.assign(new EventEmitter(), { pid: 123, unref() {} });
  const manager = new TradeBrowserManager({ winInput, spawnBrowser: () => child });
  manager.activePopup = { mode: 'in-overlay', openedAt: Date.now(), session: 1, win: { isDestroyed: () => false, isFocused: () => true, close() {} } };
  winInput.focusSession = winInput.lastOpenedSession = 2;
  assert.equal(await manager.handleTradeActionDetected(), true);
  manager.getDetectedBrowsers = () => ({ defaultPopupBrowser: { exePath: 'mock', supportsAppPopup: true } });
  const opening = manager.openTradeUrl('https://www.pathofexile.com/trade2/search/poe2/Test', { preference: 'auto-popup' });
  await new Promise(resolve => setImmediate(resolve));
  winInput.focusSession = winInput.lastOpenedSession = 3;
  child.emit('spawn');
  await opening;
  assert.equal(manager.activePopup.session, 2);
  Object.assign(manager.activePopup, { ownershipVerified: true, hwnd: '456' });
  assert.equal(await manager.handleTradeActionDetected(), true);
  assert.equal(focus, 0);
});

function uniqueMarket(pages, offline = false) {
  const { client } = market(amulet('Rare', []));
  const queries = [];
  const pagesFetched = [];
  client._fetchJson = async (url, options) => {
    if (url.endsWith('/stats')) {
      if (offline) throw new Error('offline');
      return { result: catalog };
    }
    if (url.includes('/search/')) {
      const rows = pages[queries.length];
      queries.push(JSON.parse(options.body).query);
      if (rows instanceof Error) throw rows;
      return { id: 'query' + queries.length, result: rows.map(row => row.id), total: rows.length };
    }
    const ids = url.split('/fetch/')[1].split('?')[0].split(',');
    pagesFetched.push(ids);
    assert.ok(ids.length <= 10);
    return { result: pages[queries.length - 1].filter(row => ids.includes(row.id)) };
  };
  return { client, queries, pagesFetched };
}
const uniqueRow = (i, mods, fee = 0) => ({ id: 'listing00' + i, item: { frameType: 3, ...mods },
  listing: { price: { amount: 10, currency: 'exalted' }, fee } });

test('Shopper matches bare Megalomaniac names and keeps scoped allocation text when the catalog is offline', async () => {
  const { client, queries } = uniqueMarket([[uniqueRow(1, { explicitMods: anoints.slice(1) }), uniqueRow(2, { explicitMods: anoints })]]);
  const result = await client.searchUpgradeListing({ uniqueName: 'Megalomaniac', targetStats: names });
  assert.equal(queries[0].stats[0].filters.length, 2);
  assert.deepEqual(result.listings.map(row => row.id), ['listing002']);
  for (const [uniqueName, type] of [['Megalomaniac', 'explicit'], ['Astramentis', 'enchant']]) {
    const offline = uniqueMarket([[uniqueRow(1, { [type + 'Mods']: anoints })]], true);
    const res = await offline.client.searchUpgradeListing({ uniqueName, targetMods: [{ id: type + '.stat_2954116742|5703', text: anoints[1] }] });
    assert.equal(res.listings.length, 1);
    assert.equal(offline.queries.length, 1);
  }
});

test('Exact anointments stay on the original search and later pages require an explicit action', async () => {
  const request = { uniqueName: 'Astramentis', targetStats: [anoints[1]] };
  const rows = Array.from({ length: 11 }, (_, i) => uniqueRow(i, { enchantMods: i === 10 ? anoints : [] }));
  const { client, queries, pagesFetched } = uniqueMarket([rows]);
  const page = await client.searchUpgradeListing(request);
  assert.deepEqual(page.listings, []);
  assert.deepEqual(pagesFetched, [rows.slice(0, 10).map(row => row.id)]);
  assert.ok(page.continuationToken);
  assert.deepEqual(page.extraListingIds, [rows[10].id]);
  const more = await client.fetchMoreUpgradeListings({ ...page, ids: page.extraListingIds });
  assert.deepEqual(more.listings.map(row => row.id), [rows[10].id]);
  assert.equal(queries.length, 1);
  const empty = uniqueMarket([[], new Error('second search is not allowed')]);
  const result = await empty.client.searchUpgradeListing(request);
  assert.equal(empty.queries.length, 1);
  assert.deepEqual(empty.pagesFetched, []);
  assert.equal(result.queryId, 'query1');
  assert.equal(result.relaxed, false);
  assert.deepEqual(result.omittedAnointments, []);
});

test('Whisper anointment search does not silently switch to a different amulet pool', async () => {
  const { client, queries, pagesFetched } = uniqueMarket([[uniqueRow(0, { enchantMods: anoints }, 1)], [
    uniqueRow(1, { corrupted: true }), uniqueRow(2, { mirrored: true }), uniqueRow(3, { sanctified: true }), uniqueRow(4, {})]]);
  const result = await client.searchUpgradeListing({ uniqueName: 'Astramentis', targetStats: [anoints[1]], tradeMode: 'whisper' });
  assert.deepEqual([queries.length, pagesFetched.length], [1, 1]);
  assert.deepEqual(result.listings, []);
  assert.deepEqual(result.omittedAnointments, []);
});

test('Manual Price Check verifies anointments and unconverted automatic prices never trigger a retry', async () => {
  const item = amulet('Rare', [anoints[1], '+100 to maximum Life']);
  const { client, entries, searches, fetchedIds, price } = market(item, { sparse: 5 });
  entries.slice(0, 5).forEach(row => { row.listing.price.currency = 'unknown'; });
  const result = await price();
  assert.equal(searches.length, 1);
  assert.equal(fetchedIds.length, 1);
  assert.equal(result.band.fairMarketEx, null);
  assert.equal(result.queryMeta.unconvertedListings, true);
  const parsedItem = await client.matchItemMods(item);
  entries.splice(3);
  entries.forEach((row, i) => {
    row.item.enchantMods = [[], [anoints[0]], [anoints[1]]][i];
    row.listing.price = { amount: [10, 12, 40][i], currency: 'exalted' };
  });
  const manual = await client.search({ parsedItem, selectedMods: [parsedItem.mods.find(m => m.text === anoints[1])] });
  assert.equal(manual.summary.median, 40);
  assert.equal(manual.summary.sampleSize, 1);
  assert.deepEqual(manual.listings.map(row => row.amount), [40]);
  assert.equal(searches.length, 2);
  assert.equal(fetchedIds.length, 2);
});

test('Partial quality is kept separate from missing material prices; finishing never deducts more than half', () => {
  const { debiasAndPriceComparables } = require('../hub/rare-auto-pricer');
  const item = { rarity: 'Rare', itemClass: 'Body Armours', baseType: 'Corvus Mantle', quality: 0, mods: [] };
  const listings = [10, 20, 20, 20].map((quality, index) => ({ id: 'fixture' + index, accountName: 'seller' + index,
    item: { ...item, quality }, amount: 40, currency: 'exalted', isInstantBuyout: true }));
  const quote = unit => debiasAndPriceComparables(item, listings, { currencyRates: { exaltedConversionVerified: true,
    rates: [{ name: "Armourer's Scrap", exaltedValue: unit }] } });
  const result = quote(0.5);
  assert.equal(result.band.fairMarketEx, 30);
  assert.equal(result.confidence.sampleSize, 3);
  assert.equal(result.queryMeta.partialFinishListings, 1);
  assert.equal(result.queryMeta.unknownFinishListings, 0);
  assert.match(result.confidence.reason, /partially upgraded/);
  assert.doesNotMatch(result.confidence.reason, /costs were unknown/);
  assert.equal(quote(2).band.fairMarketEx, 20);
  const missing = debiasAndPriceComparables(item, listings);
  assert.equal(missing.queryMeta.unknownFinishListings, 3);
  assert.equal(missing.band.fairMarketEx, null);
});

test('An untitled tray menu over the game and embedded Trade after a closed drawer return focus', async t => {
  const page = await openPage(t);
  const { app } = page;
  app.helper.foreground = 'Path of Exile 2';
  await app.pollFocus();
  app.helper.foreground = '';
  app.helper.replies.FOREGROUND_OWNER = String(process.pid);
  await app.pollFocus();
  await app.pollFocus();
  await app.trayMenu.find(row => row.label === 'Settings').click();
  await page.idle();
  app.helper.foreground = 'PoE2 Companion';
  await page.click('close-btn');
  await app.waitFor(() => app.helper.sent('FOCUS_POE').length, 'focus after hidden tray');
  const { TradeBrowserManager } = require('../overlay/trade-browser');
  const manager = new TradeBrowserManager({ winInput: app.winInput });
  app.winInput.setInteractiveSession(41);
  manager.activePopup = { mode: 'in-overlay', session: 41, openedAt: Date.now(), win: { isDestroyed: () => false, isFocused: () => true, close() {} } };
  app.winInput.setInteractiveSession(42, false);
  app.winInput.setInteractiveSession(43);
  app.winInput.setInteractiveSession(44, false);
  app.helper.proc.exit(0);
  app.winInput.start();
  assert.equal(app.winInput.lastOpenedSession, 43);
  const before = app.helper.sent('FOCUS_POE').length;
  await manager.handleTradeActionDetected();
  assert.equal(app.helper.sent('FOCUS_POE').length, before + 1);
});

test('External Trade tracks the newest request when two mock spawns finish in reverse order', async () => {
  const { TradeBrowserManager } = require('../overlay/trade-browser');
  const { EventEmitter } = require('node:events');
  const children = [];
  const manager = new TradeBrowserManager({ spawnBrowser: () => {
    const child = Object.assign(new EventEmitter(), { pid: 123 + children.length, unref() {} });
    children.push(child);
    return child;
  } });
  manager.getDetectedBrowsers = () => ({ defaultPopupBrowser: { exePath: 'mock', supportsAppPopup: true } });
  const open = () => manager.openTradeUrl('https://www.pathofexile.com/trade2/search/poe2/Test', { preference: 'auto-popup' });
  const first = open(), second = open();
  children[1].emit('spawn');
  await second;
  children[0].emit('spawn');
  assert.deepEqual(await first, { superseded: true });
  assert.equal(manager.activePopup.pid, children[1].pid);
});

test('Whisper continuation preserves the anointment and rejects unpriced rows', async () => {
  const stale = uniqueRow(0, { enchantMods: anoints });
  delete stale.listing.price;
  for (const exact of [[stale], Array.from({ length: 11 }, (_, i) => uniqueRow(i, { enchantMods: anoints }, 1))]) {
    const { client, queries } = uniqueMarket([exact, [uniqueRow(22, {})]]);
    const result = await client.searchUpgradeListing({ uniqueName: 'Astramentis', targetStats: [anoints[1]], tradeMode: 'whisper' });
    assert.equal(queries.length, 1);
    assert.deepEqual(result.listings, []);
    assert.deepEqual(result.omittedAnointments, []);
    assert.deepEqual(result.extraListingIds, exact.slice(10).map(row => row.id));
    if (result.extraListingIds.length) {
      const more = await client.fetchMoreUpgradeListings({ ...result, ids: result.extraListingIds });
      assert.deepEqual(more.listings, []);
      assert.equal(queries.length, 1);
    }
  }
  const { client } = uniqueMarket([[uniqueRow(1, { explicitMods: anoints })]], true);
  const result = await client.searchUpgradeListing({ uniqueName: 'Megalomaniac',
    targetMods: [{ id: 'explicit.stat_2954116742|5703', text: names[1] }] });
  assert.equal(result.listings.length, 1);
});

test('Exact Divine samples reprice from cache after a verified rate arrives; duplicate sellers never cause a retry', async () => {
  const item = amulet('Rare', [anoints[1], '+100 to maximum Life']);
  for (const sparse of [5, 10]) {
    const { client, entries, searches, fetchedIds, price } = market(item, { sparse });
    for (const row of entries.slice(0, sparse)) {
      row.listing.price = { amount: 1, currency: 'divine' };
      row.item.explicitMods = ['+100 to maximum Life'];
    }
    const first = await client.autoPriceItem(item);
    assert.equal(first.band.fairMarketEx, null);
    assert.equal(first.queryMeta.unconvertedListings, true);
    const again = await price();
    assert.equal(again.band.fairMarketEx, 100);
    assert.equal(again.band.fairMarketDiv, 1);
    assert.equal(again.queryMeta.fromCache, true);
    assert.equal(again.queryMeta.usedRelaxedFallback, false);
    assert.equal(searches.length, 1);
    assert.equal(fetchedIds.length, 1);
  }
  const repriced = market(item, { sparse: 10 });
  for (const row of repriced.entries) {
    row.listing.price = { amount: 1, currency: 'divine' };
    row.item.explicitMods = ['+100 to maximum Life'];
  }
  const initial = await repriced.client.autoPriceItem(item);
  assert.equal(initial.band.fairMarketEx, null);
  const widened = await repriced.client.lookWiderAutoPrice(item, { currencyRates: { exaltedConversionVerified: true, divineExaltedRate: 100 } });
  assert.equal(widened.band.fairMarketEx, 100, 'A fresh verified rate also reprices the original comparison used by Look wider');
  assert.ok(repriced.searches.length <= 2);
  assert.ok(repriced.fetchedIds.length <= 2);

  const { entries, price, searches, fetchedIds } = market(item, { sparse: 5 });
  for (const row of entries.slice(0, 5)) {
    row.listing.account.name = 'same';
    row.item.explicitMods = ['+100 to maximum Life'];
  }
  const result = await price();
  assert.equal(result.confidence.sampleSize, 1);
  assert.equal(result.band.fairMarketEx, null);
  assert.equal(searches.length, 1);
  assert.equal(fetchedIds.length, 1);
});

test('Manual Price Check leaves a stale anointment sample empty without paging', async () => {
  const item = amulet('Rare', [anoints[1]]);
  const { client, entries, fetchedIds, searches } = market(item);
  const parsedItem = await client.matchItemMods(item);
  entries.push({ ...structuredClone(entries[0]), id: 'last', listing: { price: { amount: 75, currency: 'exalted' } } });
  for (const row of entries.slice(0, 10)) row.item.enchantMods = [];
  const result = await client.search({ parsedItem, selectedMods: parsedItem.mods });
  assert.equal(result.total, 11);
  assert.equal(result.summary, null);
  assert.deepEqual(result.listings, []);
  assert.equal(searches.length, 1);
  assert.equal(fetchedIds.length, 1);
  assert.equal(fetchedIds[0].length, 10);
  assert.ok(!fetchedIds[0].includes('last'));
});

test('Unknown rune occupancy takes precedence over a finished quality roll', () => {
  const { debiasAndPriceComparables } = require('../hub/rare-auto-pricer');
  const item = { rarity: 'Rare', itemClass: 'Body Armours', baseType: 'Corvus Mantle', quality: 0, runeSockets: 2, filledRuneSockets: 0, mods: [] };
  const listings = [undefined, 0].map((filledRuneSockets, i) => ({ id: 'item' + i, item: { ...item, quality: i ? 0 : 20, filledRuneSockets },
    amount: 40, currency: 'exalted', isInstantBuyout: true }));
  const result = debiasAndPriceComparables(item, listings);
  assert.match(result.confidence.reason, /costs were unknown/);
  assert.doesNotMatch(result.confidence.reason, /partially upgraded/);
});

test('A pending Trade close cannot take focus from a newer embedded window', async () => {
  const { TradeBrowserManager } = require('../overlay/trade-browser');
  const { EventEmitter } = require('node:events');
  let answer, focus = 0;
  const winInput = { getActiveWindowTitle: () => new Promise(resolve => { answer = resolve; }),
    focusPoe2: async () => { focus++; } };
  class MockWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {} });
    setAlwaysOnTop() {}
    isDestroyed() { return false; }
    isFocused() { return true; }
    close() { this.emit('closed'); }
    async loadURL() {}
  }
  const manager = new TradeBrowserManager({ winInput, BrowserWindow: MockWindow });
  const open = () => manager.openTradeUrl('https://www.pathofexile.com/trade2/search/poe2/Test', { preference: 'in-overlay' });
  await open();
  const closing = manager.handleTradeActionDetected();
  await open();
  answer('PoE2 Trade');
  assert.equal(await closing, true);
  assert.equal(focus, 0);
  assert.ok(manager.activePopup);
});

test('Settings reports failed Windows login registration and retains the retry', { skip: process.platform !== 'win32' }, async t => {
  const page = await openPage(t);
  await page.receive('overlay:open-drawer', { tab: 'settings' });
  page.app.electronApp.setLoginItemSettings = () => { throw new Error('denied'); };
  await page.click('set-autostart-poe2');
  await page.click('save-client-settings-btn');
  assert.equal(page.app.readConfig().autoStartPending, true);
  assert.match(page.text('save-client-settings-btn'), /Auto-Start Pending/);
});

test('A drawer reopened during an external Trade handoff stays interactive and on top', async t => {
  const app = await startMainApp(t, { config: { tradeBrowser: 'system', onlyShowInPoe2: true } });
  app.onOpenExternal = () => app.send('overlay:set-interactive', true);
  await app.invoke('overlay:open-trade-url', 'https://www.pathofexile.com/trade2/search/poe2/Test');
  assert.equal(app.opened.length, 1);
  assert.equal(look(app.windows[0]).ignoresMouse, false);
  assert.equal(look(app.windows[0]).onTop, true);
});

test('Auto Price leaves later exact sellers outside the one bounded automatic sample', async () => {
  const { entries, searches, fetchedIds, price } = market(amulet('Rare', [...anoints, '+100 to maximum Life']));
  for (const [i, row] of entries.slice(0, 5).entries()) {
    const valid = structuredClone(row);
    valid.id = 'later' + i;
    valid.listing.price.amount = 100;
    valid.item.explicitMods = ['+100 to maximum Life'];
    entries.push(valid);
  }
  for (const row of entries.slice(0, 10)) row.item.enchantMods = [];
  const result = await price();
  assert.equal(searches.length, 1);
  assert.equal(fetchedIds.length, 1);
  assert.equal(fetchedIds[0].length, 10);
  assert.ok(fetchedIds[0].every(id => !id.startsWith('later')));
  assert.deepEqual(result.comparables, []);
});

test('Shopper rejects repriced offers and continues exact Whisper past thirty', async () => {
  const rows = Array.from({ length: 31 }, (_, i) => uniqueRow(i, { enchantMods: anoints }, i > 0 && i < 30 ? 1 : 0));
  rows[0].listing.price.amount = 100;
  const { client, queries } = uniqueMarket([rows]);
  const result = await client.searchUpgradeListing({ uniqueName: 'Astramentis', targetStats: [anoints[1]], tradeMode: 'whisper', maxPrice: 25 });
  assert.deepEqual(result.listings, []);
  const later = [];
  for (let i = 0; i < result.extraListingIds.length; i += 10) {
    const more = await client.fetchMoreUpgradeListings({ ...result, ids: result.extraListingIds.slice(i, i + 10) });
    later.push(...more.listings);
  }
  assert.deepEqual(later.map(row => row.id), [rows[30].id]);
  assert.equal(queries.length, 1);
});

test('Failed later Trade fetches retain the exact query, partial rows and retry IDs', async () => {
  for (const status of [429, 500]) {
    const rows = Array.from({ length: 11 }, (_, i) => uniqueRow(i, { enchantMods: anoints }));
    for (const row of rows.slice(0, 10)) delete row.listing.price;
    const { client } = uniqueMarket([rows]);
    const fetchPage = client._fetchJson;
    let fail = true;
    client._fetchJson = async (url, ...args) => {
      if (fail && url.includes('/fetch/' + rows[10].id)) throw Object.assign(new Error('unavailable'), { status });
      return fetchPage(url, ...args);
    };
    const result = await client.searchUpgradeListing({ uniqueName: 'Astramentis', targetStats: [anoints[1]] });
    assert.equal(result.total, 11);
    assert.deepEqual(result.extraListingIds, [rows[10].id]);
    assert.match(result.tradeUrl, /query1/);
    await assert.rejects(client.fetchMoreUpgradeListings({ ...result, ids: result.extraListingIds }), /unavailable/);
    fail = false;
    const more = await client.fetchMoreUpgradeListings({ ...result, ids: result.extraListingIds });
    assert.deepEqual(more.listings.map(row => row.id), [rows[10].id]);
    const item = amulet('Rare', [anoints[1]]);
    const manual = market(item).client;
    const parsedItem = await manual.matchItemMods(item);
    fail = true;
    manual._fetchJson = async url => url.includes('/fetch/') ? client._fetchJson(url)
      : { id: 'manual', total: 11, result: rows.map(row => row.id) };
    for (const row of rows) row.item.frameType = 2;
    const partial = await manual.search({ parsedItem, selectedMods: parsedItem.mods });
    assert.equal(partial.total, 11);
    assert.match(partial.tradeUrl, /manual/);
    assert.equal(partial.listings.length, 10);
  }
});

test('Manual Voices rejects the wrong socket count without fetching a later unselected listing', async () => {
  const { client } = market(amulet('Rare', []));
  const line = n => 'Allocates ' + n + ' Sinister Jewel sockets';
  const parsedItem = await client.matchItemMods({ rarity: 'Unique', name: 'Voices', baseType: 'Diamond', itemClass: 'Jewels',
    mods: [{ type: 'explicit', text: line(3), template: line('#'), tradeStatId: sockets, values: [3] }] });
  const rows = Array.from({ length: 11 }, (_, i) => uniqueRow(i, { name: 'Voices', baseType: 'Diamond', explicitMods: [line(i === 10 ? 3 : 5)] }));
  const requests = [];
  client._fetchJson = async url => {
    requests.push(url);
    return url.includes('/fetch/') ? { result: rows.filter(row => url.includes(row.id)) }
      : { id: 'voices', total: 11, result: rows.map(row => row.id) };
  };
  const result = await client.search({ parsedItem, selectedMods: [{ ...parsedItem.mods[0], min: 3, max: 3 }] });
  assert.deepEqual(result.listings, []);
  assert.equal(result.summary, null);
  assert.equal(requests.length, 2);
  assert.ok(!requests[1].includes(rows[10].id));
});

test('A late non-abort failure cannot close a newer embedded Trade page', async t => {
  const app = await startMainApp(t, { config: { tradeBrowser: 'in-overlay' } });
  const open = id => app.invoke('overlay:open-trade-url', 'https://www.pathofexile.com/trade2/search/poe2/Standard/' + id);
  await open('initial');
  const win = app.windows.at(-1);
  let reject;
  win.loadURL = () => new Promise((resolve, fail) => { reject = fail; });
  const old = open('old');
  win.loadURL = async () => {};
  assert.ok((await open('new')).ok);
  reject(Object.assign(new Error('reset'), { code: 'ERR_CONNECTION_RESET' }));
  assert.equal((await old).superseded, true);
  assert.equal(win.isDestroyed(), false);
});

test('Shopper continues past unpriced Voices and accepts the converted cap', async () => {
  const line = n => 'Allocates ' + n + ' Sinister Jewel sockets';
  const rows = Array.from({ length: 11 }, (_, i) => uniqueRow(i, { explicitMods: [line(i % 10 ? 5 : 3)] }));
  delete rows[0].listing.price;
  const voicesMarket = uniqueMarket([rows]);
  const voices = await voicesMarket.client.searchUpgradeListing({ uniqueName: 'Voices', targetStats: [line(3)] });
  assert.deepEqual(voices.listings, []);
  assert.deepEqual(voicesMarket.pagesFetched.map(ids => ids.length), [10]);
  const later = await voicesMarket.client.fetchMoreUpgradeListings({ ...voices, ids: voices.extraListingIds });
  assert.deepEqual(later.listings.map(row => row.id), [rows[10].id]);
  const offers = [0.07, 0.071].map((amount, i) => ({ ...uniqueRow(i, { enchantMods: anoints }), listing: { price: { amount, currency: 'divine' } } }));
  const { client, queries } = uniqueMarket([offers]);
  const result = await client.searchUpgradeListing({ uniqueName: 'Astramentis', targetStats: [anoints[1]], maxPrice: 14, divineExaltedRate: 200 });
  assert.equal(queries.length, 1);
  assert.deepEqual(result.listings.map(row => row.id), [offers[0].id]);
});

test('Explicit retries and exhausted continuations never trigger an anointable search', async () => {
  for (const matched of [true, false]) {
    const exact = Array.from({ length: 21 }, (_, i) => uniqueRow(i, { enchantMods: matched && i === 10 ? anoints : [] }));
    const { client, queries, pagesFetched } = uniqueMarket([exact, new Error('automatic fallback')]);
    const fetchPage = client._fetchJson;
    const first = await client.searchUpgradeListing({ uniqueName: 'Astramentis', targetStats: [anoints[1]], maxPrice: 15 });
    assert.equal(first.incomplete, undefined);
    assert.deepEqual(pagesFetched.map(ids => ids.length), [10]);
    client._fetchJson = async (url, ...args) => {
      if (url.includes('/fetch/')) throw new Error('busy');
      return fetchPage(url, ...args);
    };
    const more = ids => client.fetchMoreUpgradeListings({ ...first, ids });
    await assert.rejects(more(first.extraListingIds.slice(0, 10)), /busy/);
    client._fetchJson = fetchPage;
    const page = await more(first.extraListingIds.slice(0, 10));
    assert.equal(page.listings.length, Number(matched));
    const last = await more(first.extraListingIds.slice(10));
    assert.deepEqual(last.listings, []);
    assert.equal(queries.length, 1);
  }
});

test('Switching to a mock external popup supersedes the closed embedded page', async t => {
  const app = await startMainApp(t, { config: { tradeBrowser: 'in-overlay' } });
  const open = id => app.invoke('overlay:open-trade-url', 'https://www.pathofexile.com/trade2/search/poe2/Standard/' + id);
  await open('first');
  const win = app.windows.at(-1);
  let finish;
  win.loadURL = () => new Promise(resolve => { finish = resolve; });
  const old = open('loading');
  await app.invoke('overlay:save-client-config', { tradeBrowser: 'auto-popup' });
  await open('new');
  assert.ok(win.isDestroyed());
  finish();
  assert.equal((await old).ok, false);
});

test('Name-only Voices still requires a positive listing price', async () => {
  const unpriced = uniqueRow(2, {});
  delete unpriced.listing.price;
  const { client } = uniqueMarket([[uniqueRow(1, {}), unpriced]]);
  const result = await client.searchUpgradeListing({ uniqueName: 'Voices', maxPrice: 12 });
  assert.deepEqual(result.listings.map(row => row.id), ['listing001']);
});

test('An unresolved catalog anointment preserves reserves, conversions and exhausted budgets', async () => {
  const anointmentPrices = new Map([[names[1].toLowerCase(), 15]]);
  for (const [maxPrice, priceCurrency, anointReserveEx, expected] of [[25, 'exalted', 15, 25], [1, 'divine', 0, 0.85], [15, 'exalted', 0, null]]) {
    const { client, queries } = uniqueMarket([[uniqueRow(1, {})]], true);
    const result = await client.searchUpgradeListing({ uniqueName: 'Astramentis', targetStats: [anoints[1]],
      anointmentPrices, anointReserveEx, maxPrice, priceCurrency, divineExaltedRate: 100 });
    assert.equal(queries.length, Number(expected !== null));
    assert.equal(queries[0]?.filters.trade_filters.filters.price.max ?? null, expected);
    assert.equal(result.listings.length, Number(expected !== null));
  }
});

test('One-start unresolved anoint search reserves the cost on both bounds and retries only its failed page', async () => {
  for (const uniqueName of ['', 'Astramentis']) {
    const rows = [25, 39, 25].map((amount, i) => {
      const row = uniqueRow(i, { frameType: uniqueName ? 3 : 2, corrupted: i === 2 });
      row.listing.price.amount = amount;
      return row;
    });
    const { client, queries } = uniqueMarket([rows], true);
    const fetch = client._fetchJson;
    client._fetchJson = async (url, options) => {
      if (url.includes('/fetch/')) throw Object.assign(new Error('unavailable'), { status: 503 });
      return fetch(url, options);
    };
    const first = await client.searchUpgradeListing({ uniqueName, category: 'accessory.amulet', targetStats: [anoints[0]],
      maxPrice: 40, minPrice: 32, anointmentPrices: new Map([[names[0].toLowerCase(), 15]]) });
    assert.equal(first.incomplete, true);
    assert.equal(first.queryId, 'query1');
    assert.deepEqual(first.extraListingIds, rows.map(row => row.id));
    assert.equal(queries[0].filters.misc_filters.filters.corrupted.option, 'false');
    assert.deepEqual(queries[0].filters.trade_filters.filters.price, { option: 'exalted', min: 17, max: 25 });
    client._fetchJson = fetch;
    const more = await client.fetchMoreUpgradeListings({ ...first, ids: first.extraListingIds });
    assert.deepEqual(more.listings.map(row => row.id), [rows[0].id]);
    assert.deepEqual(more.omittedAnointments, [anoints[0]]);
    assert.equal(queries.length, 1);
  }
});

test('Strugglescream requires both anoints before and after explicit pagination', async () => {
  const rows = Array.from({ length: 13 }, (_, i) => {
    const row = uniqueRow(i, { enchantMods: i % 3 === 0 ? anoints : anoints.slice(0, 1) });
    row.listing.price.amount = 25;
    return row;
  });
  const { client, queries, pagesFetched } = uniqueMarket([rows, new Error('no automatic fallback')]);
  const first = await client.searchUpgradeListing({ uniqueName: 'Strugglescream', targetStats: anoints,
    maxPrice: 40, anointmentPrices: new Map([[names[0].toLowerCase(), 15], [names[1].toLowerCase(), 20]]) });
  assert.deepEqual(pagesFetched.map(ids => ids.length), [10]);
  const more = await client.fetchMoreUpgradeListings({ ...first, ids: first.extraListingIds });
  assert.deepEqual([...first.listings, ...more.listings].map(row => row.id), [0, 3, 6, 9, 12].map(i => rows[i].id));
  assert.equal(queries.length, 1);
});

test('Only Show in PoE 2 backgrounds but keeps the open drawer after leaving external Trade', async t => {
  const page = await openPage(t, { config: { tradeBrowser: 'system', onlyShowInPoe2: true } });
  const { app } = page;
  await page.receive('overlay:open-drawer', { tab: 'guide' });
  assert.equal(app.windows[0].isVisible(), true);
  await app.invoke('overlay:open-trade-url', 'https://www.pathofexile.com/trade2/search/poe2/Test');
  const future = Date.now() + 5000;
  t.mock.method(Date, 'now', () => future);
  app.helper.foreground = 'Trade - Path of Exile';
  await app.pollFocus();
  assert.equal(app.windows[0].isVisible(), true);
  app.helper.foreground = 'Discord';
  await app.pollFocus();
  await app.sleep(20);
  assert.equal(app.windows[0].isVisible(),true);
  assert.equal(look(app.windows[0]).onTop,false);
  assert.ok(app.helper.sent('LOWER_OVERLAY_BEHIND_FG').length);
  assert.equal(look(app.windows[0]).ignoresMouse,false,'visible and clickable behind Discord');
});

test('Strugglescream applies exact finished-item price bounds on both user-requested pages', async () => {
  const rows = Array.from({ length: 20 }, (_, i) => {
    const row = uniqueRow(i, { enchantMods: i % 5 < 4 ? anoints : [anoints[1]] });
    row.listing.price.amount = [30, 32, 36, 41, 35][i % 5];
    return row;
  });
  const { client, queries } = uniqueMarket([rows]);
  const first = await client.searchUpgradeListing({ uniqueName: 'Strugglescream', targetStats: anoints,
    minPrice: 32, maxPrice: 40, recipeReserve: 35 });
  const more = await client.fetchMoreUpgradeListings({ ...first, ids: first.extraListingIds });
  assert.deepEqual(queries[0].filters.trade_filters.filters.price, { option: 'exalted', min: 32, max: 40 });
  assert.deepEqual([...first.listings, ...more.listings].map(row => row.id),
    rows.filter((_, i) => i % 5 === 1 || i % 5 === 2).map(row => row.id));
  assert.equal(queries.length, 1);
});

test('A missing anointment in the Trade catalog still requires a modifiable base and a warning', async () => {
  for (const uniqueName of ['Astramentis', '']) {
    const frameType = uniqueName ? 3 : 2;
    const { client, queries } = uniqueMarket([[uniqueRow(1, { frameType }), uniqueRow(2, { frameType, corrupted: true })]], true);
    const result = await client.searchUpgradeListing({ uniqueName, category: 'accessory.amulet', maxPrice: 40,
      recipeReserve: 30, targetStats: [anoints[0]] });
    assert.equal(queries[0].filters.trade_filters.filters.price.max, 10);
    assert.equal(queries[0].filters.misc_filters.filters.corrupted.option, 'false');
    assert.deepEqual(result.listings.map(l => l.id), ['listing001']);
    assert.deepEqual(result.omittedAnointments, [anoints[0]]);
  }
});

test('Unresolved Rare anoint still requires a modifiable amulet and leaves room for the recipe', async () => {
  const rows = [25, 26, 20].map((amount, i) => {
    const row = uniqueRow(i, { frameType: 2, corrupted: i === 2 });
    row.listing.price.amount = amount;
    return row;
  });
  const { client, queries } = uniqueMarket([rows], true);
  const result = await client.searchUpgradeListing({ category: 'accessory.amulet', maxPrice: 40, recipeReserve: 15,
    targetStats: [anoints[0], '+# to maximum Life', '#% increased Rarity of Items found'] });
  assert.deepEqual(result.listings.map(l => l.id), [rows[0].id]);
  assert.equal(queries.length, 1);
  const query = queries[0];
  assert.equal(query.filters.misc_filters.filters.corrupted.option, 'false');
  assert.equal(query.filters.trade_filters.filters.price.max, 25);
  assert.deepEqual(result.omittedAnointments, [anoints[0]]);
});

test('Trade handoff preserves the panel behind loading and unrelated tabs without stealing browser shortcuts', async t => {
  const page = await openPage(t, { config: { tradeBrowser: 'system', onlyShowInPoe2: true } });
  const { app } = page;
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  for (const quick of [true, false]) {
    await page.receive('overlay:open-drawer', { tab: 'guide' });
    await app.invoke('overlay:open-trade-url', 'https://www.pathofexile.com/trade2/search/poe2/Test');
    for (const title of [...(quick ? [] : ['Video', 'Just a moment...', 'Path of Exile - Login', 'www.pathofexile.com/trade2/search']), 'Trade - Path of Exile', 'Other tab']) {
      now += quick || title === 'Video' ? 150 : 3000;
      app.helper.foreground = title + ' - Google Chrome';
      await app.pollFocus();
      assert.equal(app.windows[0].isVisible(),true,title);
      assert.equal(look(app.windows[0]).onTop,false,title);
      assert.ok(!app.hotkeys.has('Alt+L'), title);
    }
  }
});

test('Auto-Start finds the enabled Run command behind another disabled empty-args row', { skip: process.platform !== 'win32' }, async t => {
  const app = await startMainApp(t);
  app.electronApp.getLoginItemSettings = ({ path }) => ({ openAtLogin: true,
    launchItems: [false, true].map(enabled => ({ executablePath: path, args: [], enabled })) });
  await app.invoke('overlay:save-client-config', { autoStartWithPoe2: true });
  assert.equal(app.readConfig().autoStartPending, false);
});

test('Empty or repriced Rare exact listings do not relax rolls on the same action', async () => {
  for (const stale of [false, true]) for (const count of [1, 2]) {
    const repriced = uniqueRow(0, { frameType: 2, enchantMods: [anoints[0]] });
    repriced.listing.price.amount = 55;
    const { client, queries, pagesFetched } = uniqueMarket([stale ? [repriced] : [], new Error('unexpected search')]);
    const rolls = ['+# to maximum Life', '#% increased Rarity of Items found'].slice(0, count);
    const result = await client.searchUpgradeListing({ category: 'accessory.amulet', maxPrice: 40, recipeReserve: 15,
      targetStats: [anoints[0], ...rolls] });
    assert.deepEqual(result.listings, []);
    assert.equal(queries.length, 1);
    assert.equal(pagesFetched.length, Number(stale));
    assert.ok(queries[0].stats[0].filters.some(row => row.id === enchant + '|64415'));
    assert.equal(queries[0].stats[0].filters.length, count + 1);
    assert.equal(queries[0].filters.trade_filters.filters.price.max, 40);
    assert.deepEqual(result.omittedAnointments, []);
  }
});

test('The no-results browser link retains the exact anointed search and cap', async () => {
  const { client, queries } = uniqueMarket([[], new Error('unexpected search')]);
  const result = await client.searchUpgradeListing({ category: 'accessory.amulet', maxPrice: 40, recipeReserve: 15,
    targetStats: [anoints[0], '+# to maximum Life', '#% increased Rarity of Items found'] });
  assert.equal(queries.length, 1);
  assert.deepEqual(result.omittedAnointments, []);
  assert.equal(result.relaxed, false);
  const linked = JSON.parse(require('node:zlib').gunzipSync(Buffer.from(result.tradeUrl.split('/').at(-1), 'base64url')));
  assert.deepEqual(linked, queries[0]);
});

test('An unresolved enchant still needs a modifiable listing when another enchant resolved', async () => {
  for (const partial of [true, false]) {
    const rows = [{}, { corrupted: true }, { mirrored: true }, { unmodifiable: true }].map((mods, i) =>
      uniqueRow(i, { ...mods, enchantMods: partial ? [anoints[0]] : [] }));
    const { client, queries } = uniqueMarket([rows]);
    const missing = 'Allocates Unlisted Passive';
    const result = await client.searchUpgradeListing({ uniqueName: partial ? 'Strugglescream' : 'Astramentis',
      targetStats: partial ? [anoints[0], missing] : [missing], maxPrice: 40, anointReserveEx: 15 });
    assert.equal(queries[0].filters.misc_filters.filters.corrupted.option, 'false');
    assert.deepEqual(result.omittedAnointments, [missing]);
    assert.deepEqual(result.listings.map(l => l.id), [rows[0].id]);
  }
});

test('Strugglescream stays exact and revalues later-page bids using the latest verified conversion', async () => {
  const opts = { uniqueName: 'Strugglescream', targetStats: anoints, maxPrice: 40 };
  const partial = uniqueMarket([[], new Error('unexpected bare search')]);
  const first = await partial.client.searchUpgradeListing({ ...opts, recipeReserve: 20,
    anointmentPrices: new Map([[names[0].toLowerCase(), 30]]) });
  assert.equal(partial.queries.length, 1);
  assert.equal(partial.queries[0].filters.trade_filters.filters.price.max, 40);
  assert.deepEqual(first.listings, []);
  const rows = Array.from({ length: 12 }, (_, i) => {
    const row = uniqueRow(i, { enchantMods: anoints });
    row.listing.price.amount = i === 11 ? 140 : 260;
    return row;
  });
  const rates = uniqueMarket([rows]);
  const page = await rates.client.searchUpgradeListing({ ...opts, priceCurrency: 'divine', maxPrice: 3, divineExaltedRate: 100 });
  assert.equal(page.listings.length, 10);
  const more = await rates.client.fetchMoreUpgradeListings({ ...page, ids: page.extraListingIds, divineExaltedRate: 80 });
  assert.deepEqual(more.listings.map(l => l.amount), [140]);
  assert.equal(rates.queries.length, 1);
});

test('Opening a second listing preserves the backgrounded panel through loading and unrelated tabs', async t => {
  for (const other of ['Just a moment...', 'Path of Exile 2 Trade Guide - YouTube']) {
    const page = await openPage(t, { config: { tradeBrowser: 'system', onlyShowInPoe2: true } });
    const { app } = page;
    await page.receive('overlay:open-drawer', { tab: 'guide' });
    const open = id => app.invoke('overlay:open-trade-url', 'https://www.pathofexile.com/trade2/search/poe2/Test/' + id);
    const focus = async (title, visible) => {
      app.helper.foreground = title;
      await app.pollFocus();
      assert.equal(app.windows[0].isVisible(), visible, title);
    };
    await open('first');
    await focus('Trade - Path of Exile - Google Chrome', true);
    await open('second');
    for (const title of ['Trade - Path of Exile', 'Untitled - Google Chrome', 'Mozilla Firefox',
      'New tab and 3 more pages - Microsoft Edge', 'Trade - Path of Exile']) await focus(title, true);
    await focus(other + ' - Google Chrome', true);
    await app.sleep(20);
    assert.equal(look(app.windows[0]).onTop,false);
    assert.ok(app.helper.sent('LOWER_OVERLAY_BEHIND_FG').length);
    assert.equal(look(app.windows[0]).ignoresMouse,false,'visible and clickable behind the browser');
  }
  const app = await startMainApp(t, { config: { tradeBrowser: 'system', onlyShowInPoe2: false, hotkeys: { drawer: 'Ctrl+L' } } });
  app.helper.foreground = 'Path of Exile 2';
  await app.pollFocus();
  assert.ok([...app.hotkeys.keys()].some(key => /\+L$/i.test(key) && /ctrl|control/i.test(key)));
  await app.invoke('overlay:open-trade-url', 'https://www.pathofexile.com/trade2/search/poe2/Test');
  app.helper.foreground = 'Trade - Path of Exile - Google Chrome';
  await app.pollFocus();
  assert.ok(![...app.hotkeys.keys()].some(key => /\+L$/i.test(key)));
});

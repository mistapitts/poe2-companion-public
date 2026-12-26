'use strict';

// Small things in Settings, the HUD, Ask AI and the Price tab that only show when a change comes from elsewhere, or when
// answers fail or come in another order. The larger tests of these parts are in v1327-rc16-window*.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/isolated-env');

const { httpStatus, openPage } = require('./helpers/renderer-page');

const open = (page, name) => page.receive('overlay:open-drawer', { tab: name });
const RING = 'Item Class: Rings\nRarity: Rare\nDoom Loop\nGold Ring\n--------\nItem Level: 80\n--------\n+80 to maximum Life';

test('RC16 saving Settings keeps the automatic start that was switched on in the tray menu meanwhile', async (t) => {
  const page = await openPage(t, { config: { autoStartWithPoe2: false } });
  await open(page, 'settings');
  page.app.trayMenu.find((item) => /^Auto-Start/.test(item.label)).click({ checked: true });
  await page.type('set-build-card', 'Spark');
  await page.click('save-client-settings-btn');
  const saved = page.app.readConfig();
  assert.deepEqual([saved.buildCard, saved.autoStartWithPoe2, page.el('set-autostart-poe2').checked], ['Spark', true, true]);
});

test('RC16 whispers that are waiting do not come up after the whisper bar was switched off', async (t) => {
  const page = await openPage(t);
  for (const sender of ['BuyerOne', 'BuyerTwo']) await page.receive('overlay:whisper', { sender, isTrade: true, item: 'Ring', price: '1 exalted', message: `Hi from ${sender}` });
  assert.equal(page.text('whisper-sender'), 'BuyerOne');
  await open(page, 'settings');
  await page.click('set-whisper-enabled');
  await page.click('save-client-settings-btn');
  await page.click('close-btn');
  await page.advance(50_000);
  assert.equal(page.text('whisper-sender'), '', 'BuyerTwo took over although the bar is off');
});

test('RC16 a price lookup by name ends the reading of an item that was still under way', async (t) => {
  const page = await openPage(t, { answers: { 'GET /api/ninja/categories': { categories: [{ id: 'Runes', label: 'Runes' }] }, 'GET /api/ninja/overview': { rates: [{ name: 'Iron Rune' }] } } });
  const reading = page.hold('POST /api/item/parse');
  await page.receive('overlay:open-price-check', { itemText: RING, fromHotkey: true });
  assert.match(page.text('price-parse-status-bar'), /Reading item stats/);
  page.el('price-ritual-fallback-wrap').open = true;
  await page.type('price-ritual-name-input', 'Iron Rune');
  await page.click('price-ritual-lookup-btn');
  assert.equal(reading[0].entry.aborted, true);
  assert.match(page.text('price-ritual-result'), /Iron Rune/);
  assert.equal(page.text('price-parse-status-bar'), '', 'It said "Reading item stats" from then on');
});

test('RC16 an item stops saying its exchange price is loading after a failed follow-up', async (t) => {
  const page = await openPage(t);
  const reading = page.hold('POST /api/item/parse');
  await page.receive('overlay:open-price-check', { itemText: RING, fromHotkey: true });
  await reading[0].answer({ ok: true, item: { name: 'Doom Loop', rarity: 'Rare', raw: RING, mods: [] }, ninjaUnavailable: true });
  assert.match(page.text('price-ninja-banner'), /Still loading/);
  await reading[1].answer(httpStatus(500, { error: 'The hub is busy.' }));
  assert.match(page.text('price-ninja-banner'), /Exchange prices are unavailable right now/);
});

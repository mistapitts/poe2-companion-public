'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/isolated-env');

const { waitForScreenSnip } = require('../overlay/screen-snip');
const { jpegDataUrlOf, makePng, startMainApp } = require('./helpers/main-app');

/**
 * Plays one snip in virtual time. `events` are [milliseconds after the picker was asked for, change],
 * and the result is the outcome plus the time it took.
 */
async function playSnip(events, { hasSequence = true } = {}) {
  let clock = 0;
  const desk = {
    picture: 'yesterday', sequence: 5, picker: false, front: false, busy: false, superseded: false,
    copy(picture) { desk.picture = picture; desk.sequence += 1; },
  };
  const waiting = [...events];
  const result = await waitForScreenSnip({
    openPicker: async () => {},
    isPickerOpen: async () => desk.picker,
    isBackInFront: async () => desk.front,
    getClipboardState: async () => ({ sequence: hasSequence ? desk.sequence : null, ownWrite: false, recoveryPending: false }),
    readClipboardImage: async () => {
      if (desk.busy) throw new Error('busy');
      return desk.picture ? { image: desk.picture, sha256: `hash of ${desk.picture}` } : null;
    },
    isSuperseded: () => desk.superseded,
    now: () => clock,
    sleep: async (ms) => {
      const until = clock + ms;
      while (waiting.length && waiting[0][0] <= until) waiting.shift()[1](desk);
      clock = until;
    },
  });
  return { ...result, took: clock };
}

const opens = (desk) => { desk.picker = true; };
const closes = (desk) => { desk.picker = false; };
const copies = (picture) => (desk) => desk.copy(picture);

test('RC14 a snip is recognized whether Windows copies it just before or just after the picker closes', async () => {
  for (const hasSequence of [true, false]) {
    for (const events of [
      [[400, opens], [5000, copies('snip')], [5050, closes]],
      [[400, opens], [4300, copies('snip')], [5050, closes]],
      [[400, opens], [5050, closes], [5900, copies('snip')]],
    ]) {
      const result = await playSnip(events, { hasSequence });
      assert.equal(result.status, 'captured');
      assert.equal(result.image, 'snip');
    }
  }
});

test('RC14 a picture that another app copies while the picker is open is never taken for the snip', async () => {
  // RC13 returned "from Discord" in all three cases.
  const cancelled = await playSnip([[400, opens], [1500, copies('from Discord')], [6000, closes]]);
  assert.equal(cancelled.status, 'cancelled');
  assert.ok(cancelled.took < 8000, 'Cancelling the picker is noticed right away');

  const captured = await playSnip([[400, opens], [1500, copies('from Discord')], [6000, copies('snip')], [6050, closes]]);
  assert.equal(captured.image, 'snip');

  const beforePicker = await playSnip([[200, copies('from Discord')], [1200, opens], [6000, closes]]);
  assert.equal(beforePicker.status, 'cancelled');
});

test('RC14 a new picture without any sign of the picker is reported as unconfirmed, not used', async () => {
  const result = await playSnip([[1000, copies('from Discord')]]);
  assert.equal(result.status, 'unconfirmed');
  assert.equal(result.image, undefined);
});

test('RC14 the picture that was already on the clipboard is never the snip', async () => {
  const copiedAgain = await playSnip([[400, opens], [5000, copies('yesterday')], [5050, closes]]);
  assert.equal(copiedAgain.status, 'cancelled');
  const removedAndBack = await playSnip([[400, opens], [2000, copies(null)], [5000, copies('yesterday')], [5050, closes]]);
  assert.equal(removedAndBack.status, 'cancelled');
});

test('RC14 a snip still counts when another program holds the clipboard for a moment', async () => {
  const result = await playSnip([
    [400, opens], [5000, (desk) => { desk.copy('snip'); desk.busy = true; }], [5050, closes], [5700, (desk) => { desk.busy = false; }],
  ]);
  assert.equal(result.image, 'snip');
  const old = await playSnip([
    [400, opens], [1500, (desk) => { desk.copy('from Discord'); desk.busy = true; }], [5050, closes], [5100, (desk) => { desk.busy = false; }],
  ]);
  assert.equal(old.status, 'cancelled', 'It arrived long before the picker closed, even though it could only be read later');
});

test('RC14 waiting for a snip always ends', async () => {
  const gaveUp = await playSnip([[1000, (desk) => { desk.front = true; }]]);
  assert.deepEqual([gaveUp.status, gaveUp.took], ['cancelled', 3600], 'Back in the game without a picker');
  assert.equal((await playSnip([[1000, (desk) => { desk.superseded = true; }]])).status, 'superseded');
  const walkedAway = await playSnip([[400, opens]]);
  assert.deepEqual([walkedAway.status, walkedAway.took], ['cancelled', 45000]);
});

test('RC14 the app returns the picture of this snip and says when it cannot be sure', async (t) => {
  const app = await startMainApp(t);
  const stranger = makePng(30, 30, 9);
  const snip = makePng(40, 20, 5);
  app.clipboard.setPicture(makePng(10, 10, 1));

  // Another program copies a picture while the player is still selecting the region.
  app.onOpenExternal = (url) => {
    assert.equal(url, 'ms-screenclip:');
    app.helper.replies.IS_SNIP_ACTIVE = '1';
    setTimeout(() => app.clipboard.setPicture(stranger), 300);
    setTimeout(() => { app.clipboard.setPicture(snip); app.helper.replies.IS_SNIP_ACTIVE = '0'; }, 1700);
  };
  const [window] = app.windows;
  window.show();
  const first = app.invoke('overlay:capture-screen-snip');
  await app.waitFor(() => app.opened.length === 1, 'the picker to open');
  assert.equal(window.isVisible(), false, 'The overlay is out of the way');
  assert.equal((await app.invoke('overlay:capture-screen-snip')).ok, false, 'A second snip cannot start');
  assert.deepEqual(await first, { ok: true, dataUrl: jpegDataUrlOf(snip) });
  assert.equal(window.isVisible(), true);

  // The picker cannot be recognized on this PC, and a new picture shows up.
  app.onOpenExternal = () => setTimeout(() => app.clipboard.setPicture(stranger), 200);
  const result = await app.invoke('verisium:scan-tome-ocr');
  assert.equal(result.ok, false);
  assert.equal(result.needsManualPaste, true);
  assert.match(result.error, /could not confirm/);
  assert.equal(result.dataUrl, undefined);
  assert.deepEqual(app.helper.sent('OCR_IMAGE'), [], 'A picture nobody confirmed is not read');
});

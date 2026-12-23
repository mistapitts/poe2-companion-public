const POLL_MS = 200;
const MAX_WAIT_MS = 45000;
// Without any sign of the region picker for this long, it did not open or cannot be recognized on this PC.
const PICKER_OPEN_MS = 3500;
// Windows copies the snip as the picker closes. A picture that arrived earlier came from somewhere else.
const PICTURE_BEFORE_CLOSE_MS = 1000;
const PICTURE_AFTER_CLOSE_MS = 1500;

/**
 * Opens the Windows region picker and returns the picture the player selects with it.
 *
 * Any app can put a picture on the clipboard while the picker is open, so a new picture alone proves
 * nothing. It only counts when the picker was seen open, has closed again, and the picture first
 * appeared at that moment. Anything else is reported as 'unconfirmed' and is never used.
 *
 * Resolves { status: 'captured', image } or { status: 'unconfirmed' | 'cancelled' | 'superseded' }.
 */
async function waitForScreenSnip({
  openPicker,
  isPickerOpen,
  isBackInFront,
  getClipboardSequence,
  readClipboardImage,
  isSuperseded = () => false,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  let sequence = await getClipboardSequence();
  // What is already on the clipboard is never the snip, even if some program copies it again.
  const oldPicture = await readClipboardImage().catch(() => null);
  await openPicker();

  const startedAt = now();
  let latest = oldPicture;
  let latestSince = 0;
  let unreadSince = 0;
  let pickerLastSeenAt = 0;
  const newPicture = () => (latest && latest.sha256 !== oldPicture?.sha256 ? latest : null);

  while (now() - startedAt < MAX_WAIT_MS) {
    await sleep(POLL_MS);
    if (isSuperseded()) return { status: 'superseded' };

    const polledAt = now();
    const nextSequence = await getClipboardSequence();
    // The sequence number only saves work: when it is unavailable, every poll looks at the picture itself.
    if (nextSequence === null || nextSequence !== sequence || unreadSince) {
      sequence = nextSequence;
      try {
        const found = await readClipboardImage();
        if (found?.sha256 !== latest?.sha256) {
          latest = found;
          latestSince = unreadSince || polledAt;
        }
        unreadSince = 0;
      } catch {
        // Another program has the clipboard open. Try again on the next poll.
        unreadSince = unreadSince || polledAt;
      }
    }

    const pickerOpen = await isPickerOpen();
    if (isSuperseded()) return { status: 'superseded' };
    if (pickerOpen) {
      pickerLastSeenAt = now();
    } else if (pickerLastSeenAt) {
      if (newPicture() && latestSince >= pickerLastSeenAt - PICTURE_BEFORE_CLOSE_MS) return { status: 'captured', image: latest.image };
      if (now() - pickerLastSeenAt >= PICTURE_AFTER_CLOSE_MS) return { status: 'cancelled' };
    } else if (now() - startedAt >= PICKER_OPEN_MS) {
      if (newPicture()) return { status: 'unconfirmed' };
      if (await isBackInFront()) return { status: 'cancelled' };
    }
  }
  return { status: newPicture() ? 'unconfirmed' : 'cancelled' };
}

module.exports = { waitForScreenSnip };

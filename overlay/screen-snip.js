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
 * appeared at that moment. Anything else is reported as 'unconfirmed' and is never used, and so is a
 * picture that may be older than the snip because the clipboard could not be read before it. A picture that
 * this app put back after a chat command is what the player had before, so it is never the snip either.
 *
 * Resolves { status: 'captured', image } or { status: 'unconfirmed' | 'cancelled' | 'superseded' }.
 */
async function waitForScreenSnip({
  openPicker,
  isPickerOpen,
  isBackInFront,
  getClipboardState,
  readClipboardImage,
  isSuperseded = () => false,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const { sequence: firstSequence } = await getClipboardState();
  // What is already on the clipboard is never the snip, even if some program copies it again.
  // undefined: nobody knows yet, because the clipboard could not be read.
  let oldPicture = await readClipboardImage().catch(() => undefined);
  await openPicker();

  const startedAt = now();
  let sequence = firstSequence;
  let sequenceSince = startedAt;
  let latest = oldPicture;
  let latestSince = 0;
  let unreadSince = oldPicture === undefined ? startedAt : 0;
  let isOldPictureGuessed = false;
  let pickerFirstSeenAt = 0;
  let pickerLastSeenAt = 0;
  const newPicture = () => (latest && latest.sha256 !== oldPicture?.sha256 ? latest : null);
  const withoutSnip = () => ({ status: newPicture() || isOldPictureGuessed || unreadSince ? 'unconfirmed' : 'cancelled' });

  while (now() - startedAt < MAX_WAIT_MS) {
    await sleep(POLL_MS);
    if (isSuperseded()) return { status: 'superseded' };

    const polledAt = now();
    const { sequence: nextSequence } = await getClipboardState();
    // The sequence number only saves work: when it is unavailable, every poll looks at the picture itself.
    if (nextSequence === null || nextSequence !== sequence || unreadSince) {
      if (nextSequence !== sequence) sequenceSince = sequence === null ? unreadSince || polledAt : polledAt;
      sequence = nextSequence;
      try {
        const found = await readClipboardImage();
        const { sequence: sequenceAfter, ownWrite, recoveryPending } = await getClipboardState();
        // Something new arrived while we looked, or what the player had before is still on its way back.
        if (sequenceAfter !== nextSequence || recoveryPending) throw new Error('The clipboard is still changing');
        if (oldPicture === undefined) {
          // Only the sequence number can tell a picture that was copied since from one that was there before.
          const isComparable = sequence !== null && firstSequence !== null;
          const isCopiedSince = isComparable && sequence !== firstSequence;
          oldPicture = isCopiedSince ? null : found;
          isOldPictureGuessed = Boolean(found) && !isComparable;
          latest = oldPicture;
        }
        if (ownWrite && found) {
          oldPicture = found;
          latest = found;
          isOldPictureGuessed = false;
        }
        if (found?.sha256 !== latest?.sha256) {
          latest = found;
          latestSince = sequence === null ? unreadSince || polledAt : sequenceSince;
        }
        unreadSince = 0;
      } catch {
        // Another program has the clipboard open, or it is still changing. Try again on the next poll.
        unreadSince = unreadSince || polledAt;
      }
    }

    const pickerOpen = await isPickerOpen();
    if (isSuperseded()) return { status: 'superseded' };
    if (pickerOpen) {
      pickerLastSeenAt = now();
      pickerFirstSeenAt ||= pickerLastSeenAt;
    } else if (pickerLastSeenAt) {
      const isFromPicker = latestSince > pickerFirstSeenAt && latestSince >= pickerLastSeenAt - PICTURE_BEFORE_CLOSE_MS;
      if (newPicture() && isFromPicker) return { status: 'captured', image: latest.image };
      // A picture from before the picker closed belongs to another program, so this is a plain cancel.
      if (now() - pickerLastSeenAt >= PICTURE_AFTER_CLOSE_MS) return { status: isOldPictureGuessed || unreadSince ? 'unconfirmed' : 'cancelled' };
    } else if (now() - startedAt >= PICKER_OPEN_MS) {
      if (newPicture()) return { status: 'unconfirmed' };
      if (await isBackInFront()) return withoutSnip();
    }
  }
  return withoutSnip();
}

module.exports = { waitForScreenSnip };

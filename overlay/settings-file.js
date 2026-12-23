// One JSON settings file. A read that fails must never look like "there is no file yet": the next save would then
// replace everything the player has with defaults.

const fs = require('fs');
const path = require('path');

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Virus scanners, backup and sync programs can hold a file for a moment. */
function retryWhileHeld(action, tries, waitMs) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return action();
    } catch (error) {
      if (attempt >= tries || !['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
      pause(waitMs);
    }
  }
}

function parseObject(text) {
  const data = JSON.parse(text.replace(/^\uFEFF/, ''));
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new SyntaxError('Not a settings object');
  return data;
}

/** A file that is not JSON any more, after a crash or a full disk, is kept for a rescue by hand, also next to an earlier one. */
function keepDamagedCopy(file) {
  const copyName = (mark) => file.replace(/(\.json)?$/, `.damaged${mark}$1`);
  const copy = copyName('');
  try {
    if (fs.existsSync(copy)) {
      if (fs.readFileSync(copy).equals(fs.readFileSync(file))) return;
      fs.renameSync(copy, copyName(`-${Math.round(fs.statSync(copy).mtimeMs)}`));
    }
    fs.copyFileSync(file, copy);
  } catch { /* nothing more can be done */ }
}

function createSettingsFile(getPath) {
  let known = null; // the newest content this program knows of: read from the file, or meant to be in it
  let unsavedSince = 0; // when `known` could not be written; 0 = it is in the file
  let lastTryAt = 0;
  let hasRead = false;

  // Replaces the file in one step, so an interrupted write leaves the old one as it was.
  const store = (tries) => {
    const file = getPath();
    const temp = `${file}.${process.pid}.tmp`;
    lastTryAt = Date.now();
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(temp, known, { encoding: 'utf8', flush: true });
      retryWhileHeld(() => fs.renameSync(temp, file), tries, 30);
      unsavedSince = 0;
    } catch {
      unsavedSince ||= lastTryAt;
      try { fs.unlinkSync(temp); } catch { /* it was never written */ }
    }
  };

  return {
    /**
     * `data` is the newest content known, or null. `status`: 'ok', 'missing', 'damaged' (not JSON any more) or
     * 'held' (Windows does not let us read it).
     */
    read() {
      if (unsavedSince) {
        if (Date.now() - lastTryAt >= 1000) store(1);
        return { status: 'ok', data: parseObject(known) };
      }
      const file = getPath();
      const remembered = () => (known === null ? null : parseObject(known));
      let text;
      try {
        text = retryWhileHeld(() => fs.readFileSync(file, 'utf8'), hasRead ? 2 : 20, hasRead ? 10 : 50);
      } catch (error) {
        return { status: error.code === 'ENOENT' ? 'missing' : 'held', data: remembered() };
      } finally {
        hasRead = true;
      }
      try {
        const data = parseObject(text);
        known = text;
        return { status: 'ok', data };
      } catch {
        keepDamagedCopy(file);
        return { status: 'damaged', data: remembered() };
      }
    },

    /** Content that cannot be written now is kept, and tried again with later reads and with flush(). */
    write(data) {
      known = JSON.stringify(data, null, 2);
      store(6);
    },

    flush() {
      if (unsavedSince) store(6);
      // Shutdown may no longer have a usable Electron path. Return only a durable snapshot.
      return !unsavedSince && known !== null ? parseObject(known) : null;
    },

    hasPendingWrite: () => Boolean(unsavedSince),
    unsavedForMs: () => (unsavedSince ? Date.now() - unsavedSince : 0),
  };
}

module.exports = { createSettingsFile, retryWhileHeld };

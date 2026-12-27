const { canonicalHotkey, formatHotkeyDisplay } = require('./wasd-guard');

// Windows repeats a key that is held down, usually 30 times a second.
const KEY_REPEAT_MS = 150;

/**
 * Keeps the wanted shortcuts registered with Windows, and no others: a registered key is taken from every other
 * program. Remembers in plain words why a shortcut does not work.
 */
function createShortcutRegistry(globalShortcut, isHeld = null) {
  const registered = new Map(); // key -> the shortcut it belongs to
  const refusals = new Map(); // id of a shortcut -> { key, problem }
  let clashes = [];
  const presses = new Map(); // key -> { at, isWorking }

  /** Resolves when the shortcut has done its work. A key that is only held down does not start it again meanwhile. */
  const press = async (key) => {
    const last = presses.get(key);
    const at = Date.now();
    if (last?.held || (last?.isWorking && at - last.at < KEY_REPEAT_MS)) {
      last.at = at;
      return;
    }
    const current = { at, isWorking: true };
    presses.set(key, current);
    if (isHeld && /^(?:\w+Ask|chat\d+|craftCapture)$/.test(registered.get(key)?.id)) {
      current.held = true;
      const checkRelease = async () => {
        if (presses.get(key) !== current) return;
        current.held = await isHeld(key).catch(() => false);
        if (current.held) setTimeout(checkRelease, 50);
      };
      void checkRelease();
    }
    try {
      await registered.get(key)?.run();
    } finally {
      current.isWorking = false;
    }
  };

  const tryToRegister = ({ id, name, key, canChange }) => {
    const shown = `${formatHotkeyDisplay(key)} (${name})`;
    let problem = `${shown} is already used by another program, for example Exiled Exchange 2. ${canChange ? 'Choose another key in Settings, or change it in that program.' : 'Change it in that program to use it here.'}`;
    try {
      if (globalShortcut.register(key, () => press(key))) problem = '';
    } catch {
      problem = `${shown} is not a key that can be used. Choose another one in Settings.`;
    }
    if (problem) refusals.set(id, { key, problem });
    else refusals.delete(id);
    return !problem;
  };

  const release = (key) => {
    registered.delete(key);
    try { globalShortcut.unregister(key); } catch { /* it was never a valid key */ }
  };

  return {
    /**
     * `shortcuts` is a list of { id, name, key, run, isActive, canChange }. If two of them want the same key, the first
     * one gets it. A key that Windows refused is only asked for again with `retry`; that also tries the shortcuts that
     * are not active now, so a problem is known before the player needs the key.
     */
    apply(shortcuts, { retry = false } = {}) {
      const owners = new Map();
      clashes = [];
      for (const shortcut of shortcuts) {
        const wanted = canonicalHotkey(shortcut.key);
        const owner = owners.get(wanted);
        if (owner) clashes.push(`${formatHotkeyDisplay(shortcut.key)} is set for both ${owner.name} and ${shortcut.name}, so it only does the first. Change one of them in Settings.`);
        else if (wanted) owners.set(wanted, shortcut);
      }
      const usable = [...owners.values()];
      for (const [id, { key }] of [...refusals]) if (!usable.some((shortcut) => shortcut.id === id && shortcut.key === key)) refusals.delete(id);
      const active = new Set(usable.filter((shortcut) => shortcut.isActive).map((shortcut) => shortcut.key));
      for (const key of [...registered.keys()]) if (!active.has(key)) release(key);
      for (const shortcut of usable) {
        if (registered.has(shortcut.key)) {
          registered.set(shortcut.key, shortcut);
        } else if ((retry || (shortcut.isActive && !refusals.has(shortcut.id))) && tryToRegister(shortcut)) {
          if (shortcut.isActive) registered.set(shortcut.key, shortcut);
          else release(shortcut.key);
        }
      }
    },

    clear() {
      presses.clear();
      registered.clear();
      globalShortcut.unregisterAll();
    },

    listProblems: () => [...clashes, ...[...refusals.values()].map(({ problem }) => problem)],
  };
}

module.exports = { createShortcutRegistry };

const fs = require('fs');
const os = require('os');
const path = require('path');

const PRICE_CHECK_PRESETS = new Set([
  'F2',
  'F3',
  'F4',
  'CommandOrControl+G',
  'CommandOrControl+X',
  'CommandOrControl+E',
  'CommandOrControl+D',
]);

function resolveElectronDocumentsDir() {
  try {
    const electron = require('electron');
    if (typeof electron?.app?.getPath === 'function') {
      return String(electron.app.getPath('documents') || '').trim();
    }
  } catch { /* Not running inside Electron main process */ }
  return '';
}

function getCandidatePoe2ConfigPaths({ documentsDir = '' } = {}) {
  const candidates = [];
  const addDocs = (docsDir) => {
    if (!docsDir || typeof docsDir !== 'string') return;
    const full = path.join(docsDir, 'My Games', 'Path of Exile 2', 'poe2_production_Config.ini');
    if (!candidates.includes(full)) candidates.push(full);
  };
  const effectiveDocs = String(documentsDir || '').trim() || resolveElectronDocumentsDir();
  if (effectiveDocs) addDocs(effectiveDocs);
  for (const envKey of ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial']) {
    if (process.env[envKey]) addDocs(path.join(process.env[envKey], 'Documents'));
  }
  const home = os.homedir();
  addDocs(path.join(home, 'OneDrive', 'Documents'));
  addDocs(path.join(home, 'Documents'));
  if (process.env.USERPROFILE) addDocs(path.join(process.env.USERPROFILE, 'Documents'));
  return candidates;
}

function getDefaultPoe2ConfigPath(options = {}) {
  const effectiveDocs = String(options?.documentsDir || '').trim() || resolveElectronDocumentsDir();
  const candidates = getCandidatePoe2ConfigPaths({ ...options, documentsDir: effectiveDocs });
  const existing = [];
  for (let i = 0; i < candidates.length; i += 1) {
    try {
      const stat = fs.statSync(candidates[i]);
      existing.push({ path: candidates[i], mtimeMs: Number(stat?.mtimeMs || 0), priority: i });
    } catch (err) {
      if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') continue;
      // If the authoritative primary Documents INI failed with a permissions/I/O error (e.g. EACCES/EPERM),
      // keep it as the primary candidate rather than silently falling through to a stale secondary mouse INI!
      if (i === 0 && effectiveDocs) {
        return candidates[0];
      }
    }
  }
  if (!existing.length) return candidates[0];
  if (effectiveDocs && existing[0].priority === 0) return existing[0].path;
  existing.sort((a, b) => b.mtimeMs - a.mtimeMs || a.priority - b.priority);
  return existing[0].path;
}

// The game's action keys are stored as Windows key codes.
const FUNCTION_KEY_CODES = new Map(Array.from({ length: 12 }, (_, i) => [`F${i + 1}`, 112 + i]));

function parsePoe2WasdFromIni(iniText) {
  if (!iniText || typeof iniText !== 'string') return false;
  return /^\s*user_input_mode\s*=\s*wasd\b/im.test(iniText);
}

function detectPoe2WasdMode(configPathOrOptions = null) {
  let pathsToCheck;
  if (typeof configPathOrOptions === 'string' && configPathOrOptions.trim()) {
    pathsToCheck = [configPathOrOptions];
  } else {
    const opts = configPathOrOptions && typeof configPathOrOptions === 'object' ? configPathOrOptions : {};
    const best = getDefaultPoe2ConfigPath(opts);
    const all = getCandidatePoe2ConfigPaths(opts);
    pathsToCheck = [best, ...all.filter((p) => p !== best)];
  }
  for (const candidate of pathsToCheck) {
    if (!candidate) continue;
    try {
      fs.statSync(candidate);
    } catch (err) {
      if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') continue;
      // Do not fall through to a lower-priority stale INI on EACCES/EPERM/I/O error.
      return null;
    }
    try {
      const raw = fs.readFileSync(candidate, 'utf8');
      const m = raw.match(/^\s*user_input_mode\s*=\s*([^\r\n;#]*)/im);
      if (!m) return null;
      const val = String(m[1] || '').trim().toLowerCase();
      if (!val) return null;
      if (val === 'wasd') return true;
      if (/^(?:mouse|click(?:_to_move)?|keyboard_and_mouse|keyboard|controller|gamepad)$/.test(val)) return false;
      // Unknown / incomplete value: treat as uncertain (null) rather than confirmed non-WASD.
      return null;
    } catch {
      // Do not fall through to a lower-priority stale INI if the primary INI exists but failed to read.
      return null;
    }
  }
  return null;
}

/** The same text for every way to write one key combination, or '' if it is none. */
function canonicalHotkey(accelerator) {
  const parts = String(accelerator || '').split('+').map((part) => part.trim().toUpperCase()).filter(Boolean);
  const key = parts.pop() || '';
  const modifiers = parts.map((part) => (/^(?:CTRL|CONTROL|COMMANDORCONTROL|CMDORCTRL)$/.test(part) ? 'CTRL' : part === 'META' ? 'SUPER' : part));
  return key && [...new Set(modifiers)].sort().concat(key).join('+');
}

const ASK_HOTKEY_DEFAULTS = { itemAsk: 'Alt+Q', screenAsk: 'Alt+S', bothAsk: 'Alt+A' };
// One for each of the three, and others for a player who uses these already. F1 and F8 are the game's own, F2 is the automatic
// price check, F5 to F8 are the chat commands, and Windows keeps F12. F4 closes the game while Alt is held.
const WASD_ASK_KEYS = ['F9', 'F10', 'F11', 'F3', 'CommandOrControl+F9', 'CommandOrControl+F10', 'CommandOrControl+F11'];

/**
 * The keys of the three Ask actions. Somebody who moves with WASD and holds Alt to see the names of items on the ground
 * would press Alt+S, Alt+A and Alt+Q all the time, so they get function keys, unless they chose keys of their own.
 * An own key for one action leaves the keys of the others as they are.
 * `taken` are the keys that already do something else in the app or in the game.
 */
function resolveAskHotkeys({ wasdDetected, saved = {}, customized = {}, taken = [] } = {}) {
  const actions = Object.keys(ASK_HOTKEY_DEFAULTS);
  const isOwnKey = (action) => Boolean(saved?.[action])
    && (customized?.[action] === true || canonicalHotkey(saved[action]) !== canonicalHotkey(ASK_HOTKEY_DEFAULTS[action]));
  const keys = Object.fromEntries(actions.map((action) => [action, isOwnKey(action) ? saved[action] : null]));
  if (wasdDetected === true) {
    const used = new Set([...taken, ...Object.values(keys)].map(canonicalHotkey));
    const isFree = (key) => !used.has(canonicalHotkey(key));
    const take = (key) => { if (!key || !isFree(key)) return null; used.add(canonicalHotkey(key)); return key; };
    actions.forEach((action, i) => { keys[action] ||= take(WASD_ASK_KEYS[i]); });
    for (const action of actions) keys[action] ||= take(WASD_ASK_KEYS.find(isFree));
  }
  return Object.fromEntries(actions.map((action) => [action, keys[action] || ASK_HOTKEY_DEFAULTS[action]]));
}

/** A key combination as Electron wants it. Anything the player cannot mean as a hotkey becomes `fallback`. */
function normalizePriceCheckHotkey(raw, fallback = 'CommandOrControl+D') {
  const clean = String(raw || '').trim();
  if (!clean) return fallback;
  const canonical = clean
    .replace(/(?:^|\+)(?:Ctrl|Control)(?=\+)/gi, (m) => (m.startsWith('+') ? '+CommandOrControl' : 'CommandOrControl'));
  for (const preset of PRICE_CHECK_PRESETS) {
    if (preset.toLowerCase() === canonical.toLowerCase()) return preset;
  }
  if (/^F(?:[1-9]|1[0-2])$/i.test(canonical)) return canonical.toUpperCase();
  const parts = canonical.split('+').map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2 && parts.length <= 4) {
    const modMap = {
      commandorcontrol: 'CommandOrControl',
      cmdorctrl: 'CommandOrControl',
      alt: 'Alt',
      shift: 'Shift',
      super: 'Super',
      meta: 'Super',
    };
    const mods = [];
    const seen = new Set();
    let validMods = true;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const m = modMap[parts[i].toLowerCase()];
      if (!m || seen.has(m)) { validMods = false; break; }
      seen.add(m);
      mods.push(m);
    }
    const key = parts[parts.length - 1].toUpperCase();
    if (validMods && mods.length && (/^[A-Z0-9]$/.test(key) || /^F(?:[1-9]|1[0-2])$/.test(key))) {
      return `${mods.join('+')}+${key}`;
    }
  }
  return fallback;
}

function detectInventoryKey(options = {}) {
  try {
    const ini = fs.readFileSync(getDefaultPoe2ConfigPath(options), 'utf8');
    const wasd = parsePoe2WasdFromIni(ini) && /^\s*\[WASD_ACTION_KEYS\]\s*$/im.test(ini);
    let active = false;
    for (const raw of ini.split(/\r?\n/)) {
      const line = raw.trim();
      if (line.startsWith('[')) active = line.toUpperCase() === (wasd ? '[WASD_ACTION_KEYS]' : '[ACTION_KEYS]');
      const vk = active && Number(line.match(/^open_inventory_panel\s*=\s*(\d+)\b/i)?.[1]);
      if (vk > 0 && vk < 255) return vk;
    }
  } catch { /* No readable game settings. Keep watching the default. */ }
  return 73; // I
}

function isPoe2KeyBoundInIni(iniText, keyName = 'F2', { wasdMode = null } = {}) {
  if (!iniText || typeof iniText !== 'string') return false;
  const cleanKey = String(keyName || '').trim().toUpperCase();
  const targetVk = FUNCTION_KEY_CODES.get(cleanKey) || null;
  const isWasd = wasdMode !== null ? Boolean(wasdMode) : parsePoe2WasdFromIni(iniText);
  const hasWasdSection = /^\s*\[WASD_ACTION_KEYS\]\s*$/im.test(iniText);
  const targetSectionRe = isWasd && hasWasdSection ? /^\[WASD_ACTION_KEYS\]$/i : /^\[ACTION_KEYS\]$/i;
  let inTargetSection = false;
  for (const rawLine of iniText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    if (/^\[/.test(line)) {
      inTargetSection = targetSectionRe.test(line);
      continue;
    }
    if (!inTargetSection) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const val = line.slice(eqIdx + 1).trim();
    if (!val || val === '0' || val === '-1') continue;
    if (val.toUpperCase() === cleanKey) return true;
    if (targetVk && new RegExp(`(?:^|\\D)${targetVk}(?:\\D|$)`).test(val)) return true;
  }
  return false;
}

/** The function keys the player uses in the game itself. */
function detectPoe2BoundFunctionKeys(configPathOrOptions = null) {
  return [...FUNCTION_KEY_CODES.keys()].filter(createBoundKeyCheck(configPathOrOptions));
}

function detectPoe2BoundKey(keyName = 'F2', configPathOrOptions = null) {
  return createBoundKeyCheck(configPathOrOptions)(keyName);
}

function createBoundKeyCheck(configPathOrOptions) {
  let pathsToCheck;
  if (typeof configPathOrOptions === 'string' && configPathOrOptions.trim()) {
    pathsToCheck = [configPathOrOptions];
  } else {
    const opts = configPathOrOptions && typeof configPathOrOptions === 'object' ? configPathOrOptions : {};
    const best = getDefaultPoe2ConfigPath(opts);
    const all = getCandidatePoe2ConfigPaths(opts);
    pathsToCheck = [best, ...all.filter((p) => p !== best)];
  }
  for (const candidate of pathsToCheck) {
    if (!candidate) continue;
    try {
      const raw = fs.readFileSync(candidate, 'utf8');
      return (keyName) => isPoe2KeyBoundInIni(raw, keyName);
    } catch { /* try next */ }
  }
  return () => false;
}

function resolveEffectivePriceCheckHotkey({ wasdDetected, savedHotkey, customized, f2BoundInGame = false } = {}) {
  const defaultHotkey = 'CommandOrControl+D';
  const normalized = normalizePriceCheckHotkey(savedHotkey, defaultHotkey);
  if (customized === true && savedHotkey) return normalized;
  if (wasdDetected === true) {
    // Do NOT auto-steal F2 (even if previously auto-saved) if the player bound F2 in-game!
    if (f2BoundInGame && (normalized === defaultHotkey || normalized === 'F2')) return defaultHotkey;
    if (normalized === defaultHotkey) return 'F2';
  }
  if (wasdDetected === false && customized === false && normalized === 'F2') return defaultHotkey;
  return normalized;
}

function formatHotkeyDisplay(accelerator) {
  return String(accelerator || 'CommandOrControl+D')
    .replace(/CommandOrControl/gi, 'Ctrl');
}

module.exports = {
  detectInventoryKey,
  PRICE_CHECK_PRESETS,
  getCandidatePoe2ConfigPaths,
  getDefaultPoe2ConfigPath,
  parsePoe2WasdFromIni,
  detectPoe2WasdMode,
  isPoe2KeyBoundInIni,
  detectPoe2BoundKey,
  detectPoe2BoundFunctionKeys,
  canonicalHotkey,
  ASK_HOTKEY_DEFAULTS,
  resolveAskHotkeys,
  normalizePriceCheckHotkey,
  resolveEffectivePriceCheckHotkey,
  formatHotkeyDisplay,
};

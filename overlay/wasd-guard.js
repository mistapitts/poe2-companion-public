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
      if (fs.existsSync(candidates[i])) {
        const stat = fs.statSync(candidates[i]);
        existing.push({ path: candidates[i], mtimeMs: Number(stat?.mtimeMs || 0), priority: i });
      }
    } catch { /* ignore */ }
  }
  if (!existing.length) return candidates[0];
  if (effectiveDocs && existing[0].priority === 0) return existing[0].path;
  existing.sort((a, b) => b.mtimeMs - a.mtimeMs || a.priority - b.priority);
  return existing[0].path;
}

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
    try {
      if (!candidate || !fs.existsSync(candidate)) continue;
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
      continue;
    }
  }
  return null;
}

function hotkeyUsesWasdMoveKey(accelerator) {
  const clean = String(accelerator || '').trim();
  if (!clean) return false;
  const parts = clean.split('+').map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return false;
  const key = parts[parts.length - 1].toUpperCase();
  return key === 'W' || key === 'A' || key === 'S' || key === 'D';
}

function normalizePriceCheckHotkey(raw, fallback = 'CommandOrControl+D') {
  const clean = String(raw || '').trim();
  if (!clean) return fallback;
  const canonical = clean.replace(/^Ctrl\+/i, 'CommandOrControl+');
  for (const preset of PRICE_CHECK_PRESETS) {
    if (preset.toLowerCase() === canonical.toLowerCase()) return preset;
  }
  if (/^F(?:[2-9]|1[0-2])$/i.test(canonical)) return canonical.toUpperCase();
  const combo = canonical.match(/^(CommandOrControl|Alt)\+([A-Z])$/i);
  if (combo) {
    const mod = combo[1].toLowerCase() === 'alt' ? 'Alt' : 'CommandOrControl';
    return `${mod}+${combo[2].toUpperCase()}`;
  }
  return fallback;
}

function resolveEffectivePriceCheckHotkey({ wasdDetected, savedHotkey, customized } = {}) {
  const defaultHotkey = 'CommandOrControl+D';
  const normalized = normalizePriceCheckHotkey(savedHotkey, defaultHotkey);
  if (customized === true && savedHotkey) return normalized;
  if (wasdDetected === true && normalized === defaultHotkey) return 'F2';
  if (wasdDetected === false && customized === false && normalized === 'F2') return defaultHotkey;
  return normalized;
}

function formatHotkeyDisplay(accelerator) {
  return String(accelerator || 'CommandOrControl+D')
    .replace(/CommandOrControl/gi, 'Ctrl');
}

module.exports = {
  PRICE_CHECK_PRESETS,
  getCandidatePoe2ConfigPaths,
  getDefaultPoe2ConfigPath,
  parsePoe2WasdFromIni,
  detectPoe2WasdMode,
  hotkeyUsesWasdMoveKey,
  normalizePriceCheckHotkey,
  resolveEffectivePriceCheckHotkey,
  formatHotkeyDisplay,
};

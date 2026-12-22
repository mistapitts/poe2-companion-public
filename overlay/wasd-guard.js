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

function getCandidatePoe2ConfigPaths() {
  const candidates = [];
  const addDocs = (docsDir) => {
    if (!docsDir || typeof docsDir !== 'string') return;
    const full = path.join(docsDir, 'My Games', 'Path of Exile 2', 'poe2_production_Config.ini');
    if (!candidates.includes(full)) candidates.push(full);
  };
  const home = os.homedir();
  addDocs(path.join(home, 'Documents'));
  if (process.env.USERPROFILE) addDocs(path.join(process.env.USERPROFILE, 'Documents'));
  for (const envKey of ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial']) {
    if (process.env[envKey]) addDocs(path.join(process.env[envKey], 'Documents'));
  }
  addDocs(path.join(home, 'OneDrive', 'Documents'));
  return candidates;
}

function getDefaultPoe2ConfigPath() {
  const candidates = getCandidatePoe2ConfigPaths();
  return candidates.find((p) => {
    try { return fs.existsSync(p); } catch { return false; }
  }) || candidates[0];
}

function parsePoe2WasdFromIni(iniText) {
  if (!iniText || typeof iniText !== 'string') return false;
  return /^\s*user_input_mode\s*=\s*wasd\b/im.test(iniText);
}

function detectPoe2WasdMode(configPath = null) {
  const pathsToCheck = configPath ? [configPath] : getCandidatePoe2ConfigPaths();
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

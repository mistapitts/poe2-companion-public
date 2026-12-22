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

function getDefaultPoe2ConfigPath() {
  return path.join(os.homedir(), 'Documents', 'My Games', 'Path of Exile 2', 'poe2_production_Config.ini');
}

function parsePoe2WasdFromIni(iniText) {
  if (!iniText || typeof iniText !== 'string') return false;
  return /^\s*user_input_mode\s*=\s*wasd\b/im.test(iniText);
}

function detectPoe2WasdMode(configPath = getDefaultPoe2ConfigPath()) {
  try {
    if (!configPath || !fs.existsSync(configPath)) return null;
    const raw = fs.readFileSync(configPath, 'utf8');
    if (!/^\s*user_input_mode\s*=/im.test(raw)) return null;
    return parsePoe2WasdFromIni(raw);
  } catch {
    return null;
  }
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
  getDefaultPoe2ConfigPath,
  parsePoe2WasdFromIni,
  detectPoe2WasdMode,
  hotkeyUsesWasdMoveKey,
  normalizePriceCheckHotkey,
  resolveEffectivePriceCheckHotkey,
  formatHotkeyDisplay,
};

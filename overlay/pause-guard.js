/**
 * Smart Auto-Pause safety checks (100% read-only & GGG-safe):
 * 1) Recognizes safe Town & Hideout zones so Auto-Pause skips when you can't die.
 * 2) Recognizes PoE2 pause screens (Escape menu, Passive Tree, Atlas Tree) from
 *    Windows built-in offline OCR text so Auto-Pause never accidentally unpauses!
 */

const SAFE_TOWN_NAMES = new Set([
  'clearfell encampment',
  'the ardura caravan',
  'ardura caravan',
  'ziggurat encampment',
  'the ziggurat encampment',
  'kingsmarch',
  'oriath harbour',
  'the hideaway',
  'all that remains',
  'ziggurat refuge',
  'the ziggurat refuge',
]);

function isSafeTownOrHideout(zoneName) {
  if (!zoneName || typeof zoneName !== 'string') return false;
  const norm = zoneName.trim().toLowerCase();
  if (!norm) return false;
  if (/\bhideout\b/i.test(norm)) return true;
  return SAFE_TOWN_NAMES.has(norm);
}

const ESCAPE_MENU_MARKERS = [
  /\bRESUME\b/,
  /\bOPTIONS\b/,
  /\bCHARACTER\s+SELECT(?:ION)?\b/,
  /\bEXIT\s+TO\s+LOG\s*IN\b/,
  /\bEXIT\s+PATH\s+OF\s+EXILE\b/,
  /\b(?:RETURN|RESPAWN)\s+TO\s+CHECKPOINT\b/,
  /\bMICROTRANSACTIONS\b/,
];

function detectPoe2PausedFromOcrText(ocrText) {
  if (!ocrText || typeof ocrText !== 'string') {
    return { paused: false, reason: null };
  }
  const norm = ocrText.replace(/\s+/g, ' ').trim().toUpperCase();
  if (!norm) return { paused: false, reason: null };

  // 1. Explicit PoE2 pause banner
  if (/\bGAME\s+PAUSED\b/.test(norm)) {
    return { paused: true, reason: 'game-paused-banner' };
  }

  // 2. Escape menu button cluster (require 2+ distinct menu items to avoid item-tooltip false positives)
  let escMatches = 0;
  for (const re of ESCAPE_MENU_MARKERS) {
    if (re.test(norm)) escMatches += 1;
  }
  if (escMatches >= 2) {
    return { paused: true, reason: 'escape-menu' };
  }

  // 3. Explicit PAUSED word paired with at least one Escape menu button
  if (/\bPAUSED\b/.test(norm) && escMatches >= 1) {
    return { paused: true, reason: 'paused-with-menu' };
  }

  // 4. Full-screen solo pause trees (pressing Esc or P while these are open would CLOSE them and unpause!)
  if (/\bPASSIVE\s+SKILLS?\b/.test(norm) || /\bREFUND\s+PASSIVES?\b/.test(norm) || /\bWEAPON\s+SET\s+PASSIVE/.test(norm)) {
    return { paused: true, reason: 'passive-tree' };
  }
  if (/\bATLAS\s+(?:PASSIVE|SKILL)\b/.test(norm)) {
    return { paused: true, reason: 'atlas-tree' };
  }

  return { paused: false, reason: null };
}

module.exports = {
  isSafeTownOrHideout,
  detectPoe2PausedFromOcrText,
};

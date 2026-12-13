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

const CHAR_ATTR_MARKERS = [/\bSTRENGTH\b/, /\bDEXTERITY\b/, /\bINTELLIGENCE\b/];
const CHAR_DEF_MARKERS = [
  /\bARMOUR\b/,
  /\bEVASION\b/,
  /\bENERGY\s+SHIELD\b/,
  /\bDEFENCES\b/,
  /\bRESISTANCES\b/,
];

/**
 * Detects whether Path of Exile 2 currently has a left-side or full-screen UI panel open
 * (Stash, Vendor/Merchant, Salvage, Reforge, Currency Exchange, Trade, World Map,
 * Character Sheet, Skills, Passive/Atlas Tree, Social, Cosmetics) so the top-left
 * Zone Guide can automatically collapse into a slim single-row bar out of the way!
 */
function detectPoe2LeftPanelFromOcrText(ocrText) {
  if (!ocrText || typeof ocrText !== 'string') {
    return { open: false, panel: null };
  }
  const norm = ocrText.replace(/\s+/g, ' ').trim().toUpperCase();
  if (!norm) return { open: false, panel: null };

  // 1. Inventory panel on the right opens automatically with Stash, Guild Stash, Vendors,
  //    Salvage Bench, Reforging Bench, Currency Exchange, and Player Trade!
  if (/\bINVENTORY\b/.test(norm)) {
    return { open: true, panel: 'stash-or-inventory' };
  }
  if (/\b(?:GUILD\s+)?STASH\b/.test(norm)) {
    return { open: true, panel: 'stash' };
  }
  if (/\b(?:PURCHASE\s+ITEMS|SELL\s+ITEMS|CURRENCY\s+EXCHANGE|REFORGING\s+BENCH|SALVAGE\s+BENCH)\b/.test(norm)) {
    return { open: true, panel: 'vendor-or-bench' };
  }

  // 2. World Map (U)
  if (
    (/\bWORLD\b/.test(norm) && /\bQUESTS\b/.test(norm)) ||
    /\bSHOW\s+POINTS\s+OF\s+INTEREST\b/.test(norm)
  ) {
    return { open: true, panel: 'world-map' };
  }

  // 3. Passive Tree / Atlas Tree
  if (/\bPASSIVE\s+SKILLS?\b/.test(norm) || /\bATLAS\s+(?:PASSIVE|SKILL)\b/.test(norm)) {
    return { open: true, panel: 'passive-tree' };
  }

  // 4. Character Sheet (C) — require 2+ attributes + 1+ defence stat (zero combat/guide false positives)
  const attrCount = CHAR_ATTR_MARKERS.filter((re) => re.test(norm)).length;
  const defCount = CHAR_DEF_MARKERS.filter((re) => re.test(norm)).length;
  if (attrCount >= 2 && defCount >= 1) {
    return { open: true, panel: 'character-sheet' };
  }

  // 5. Skills Panel (G)
  if (
    /\bSKILL\s+GEMS\b/.test(norm) ||
    /\bEQUIPPED\s+SKILLS\b/.test(norm) ||
    (/\bDPS\b/.test(norm) && /\bSPIRIT\b/.test(norm) && /\bSUPPORT\b/.test(norm))
  ) {
    return { open: true, panel: 'skills' };
  }

  // 6. Social (S) / Cosmetics (K)
  if (/\bSOCIAL\b/.test(norm) && (/\bFRIENDS\b/.test(norm) || /\bPARTY\b/.test(norm) || /\bGUILD\b/.test(norm))) {
    return { open: true, panel: 'social' };
  }
  if (/\bCOSMETICS\b/.test(norm) && (/\bMICROTRANSACTIONS\b/.test(norm) || /\bPORTAL\b/.test(norm) || /\bARMOUR\b/.test(norm))) {
    return { open: true, panel: 'cosmetics' };
  }

  return { open: false, panel: null };
}

module.exports = {
  isSafeTownOrHideout,
  detectPoe2PausedFromOcrText,
  detectPoe2LeftPanelFromOcrText,
};

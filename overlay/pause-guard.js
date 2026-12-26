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
  'ziggurat encampment (past)',
  'kingsmarch', // not "Ruins of Kingsmarch", where a boss is fought
  'the hideaway',
  'all that remains',
  'ziggurat refuge',
  'the ziggurat refuge',
]);

function isSafeTownOrHideout(zoneName, areaId = '') {
  if (!zoneName || typeof zoneName !== 'string') return false;
  const norm = zoneName.trim().toLowerCase();
  if (!norm) return false;
  if (/^Map|_Claimable/i.test(areaId)) return false;
  if (/\bhideout\b/i.test(norm)) return /^Hideout/i.test(areaId);
  return SAFE_TOWN_NAMES.has(norm);
}

function normalizePauseKey(raw = 'p') {
  const clean = String(raw || '').trim().toLowerCase();
  if (!clean || clean === 'p' || clean === 'passive') return 'p';
  if (clean === 'u' || clean === 'map' || clean === 'world-map') return 'u';
  if (clean === 'esc' || clean === 'escape') return 'esc';
  if (/^[a-z]$/.test(clean)) return clean;
  if (/^f(?:[1-9]|1[0-2])$/.test(clean)) return clean;
  return 'p';
}

const ESCAPE_MENU_MARKERS = [
  /\bRESUME(?:\s+GAME)?\b/,
  /\bOPTIONS(?:\s+MENU)?\b/,
  /\bCHARACTER\s+SELECT(?:ION)?\b/,
  /\bEXIT\s+TO\s+LOG\s*IN\b/,
  /\bEXIT\s+PATH\s+OF\s+EXILE\b/,
  /\b(?:RETURN|RESPAWN)\s+TO\s+CHECKPOINT\b/,
  /\bMICROTRANSACTIONS\b/,
];

const PAUSE_UI_LABEL_PREFIX_RE = /^(?:[+•·@#*~\-|./\\[\]():\s]*)(?:(?:(?:I|II|l|ll|1|11|2)\s+)?WEAPON\s+SET|SKILL\s+POI\S{0,4}TS?|ASCENDANCY\s+POI\S{0,3}TS?|(?:\d+\s+)?POINTS?\s+AVAILABLE|(?:p\s+)?SEARCH(?:\s+HERE)?|RESUME(?:\s+GAME)?|OPTIONS(?:\s+MENU)?|MICROTRANSACTIONS|EXIT(?:\s+TO\s+LOG\s*IN(?:\s+SCREEN)?|\s+TO\s+CHARACTER\s+SELECT(?:ION)?|\s+PATH\s+OF\s+EXILE(?:\s+2)?)?|CHARACTER\s+SELECT(?:ION)?|(?:RETURN|RESPAWN)\s+TO\s+CHECKPOINT|WORLD(?:\s+MAP)?(?:\s+QUESTS)?|QUESTS|SHOW\s+POINTS\s+OF\s+INTEREST|GAME\s+PAUSED|PASSI?[A-Z0-9]{1,4}\s+SKILLS?|PASSIVE\s+TREE|ATLAS\s+(?:PASSIVE|SKILL)\s+TREE|ATLAS\s+(?:PASSIVE|TREE)|REFUND\s+PASSIVES?)(?:\s*:|\s*$|\s+\d|\s+[I12]\b|[.!|•·\-–—\s]*$)/i;

// Canonical standalone PoE 2 pause & panel labels recognized in ANY capitalization (UPPER / Title / Sentence / lower)
// BEFORE generic lowercase-prose rejection, so chat-context ambiguity checks never miss sentence/lowercase controls
// while still ignoring ordinary conversational fragments like "any options?" or "resume later".
const EXACT_CANONICAL_PAUSE_LABEL_RE = /^(?:[+•·@#*~\-|./\\[\]()\s]*)(?:GAME\s+PAUSED|PAUSED|RESUME(?:\s+GAME)?|OPTIONS(?:\s+MENU)?|CHARACTER\s+SELECT(?:ION)?|EXIT(?:\s+TO\s+LOG\s*IN(?:\s+SCREEN)?|\s+TO\s+CHARACTER\s+SELECT(?:ION)?|\s+PATH\s+OF\s+EXILE(?:\s+2)?)?|(?:RETURN|RESPAWN)\s+TO\s+CHECKPOINT|MICROTRANSACTIONS|PASSI?[A-Z0-9]{1,4}\s+SKILLS?|PASSIVE\s+TREE|ATLAS\s+(?:PASSIVE|SKILL)\s+TREE|ATLAS\s+(?:PASSIVE|TREE)|(?:(?:I|II|l|ll|1|11|2)\s+)?WEAPON\s+SET(?:\s*:?|\s+[I12])?|SKILL\s+POI\S{0,4}TS?|ASCENDANCY\s+POI\S{0,3}TS?|REFUND\s+PASSIVES?|(?:\d+\s+)?POINTS?\s+AVAILABLE|(?:p\s+)?SEARCH(?:\s+HERE)?|WORLD(?:\s+MAP)?(?:\s+QUESTS)?|QUESTS|SHOW\s+POINTS\s+OF\s+INTEREST|(?:ACT\s+[1-6](?:\s+ACT\s+[1-6])*))(?:\s*[:\-–—]?\s*(?:[\dO/()]+|[I12]+(?:\s*\([\dO]+\))?))?[.!|•·\-–—\]\[()~\s]*$/i;

const STRONG_CHAT_STARTER_RE = /^(?:[|•·\s]*)(?:\[(?:Global|Trade|Party|Guild|Whisper|Local)\b|(?:C|I|l|\()\s*(?:Global|Trade|Party|Guild|Whisper|Local)\s*[\])]|<[\p{L}\p{M}0-9_ -]{1,16}>\s*[^:]+:|(?:From|To)\s+[^:]+:|\d{1,2}:\d{2}(?::\d{2})?\s+|:?\s*(?:YOU\s+HAVE\s+RECEIVED|QUEST\s+(?:UPDATED|COMPLETE))\b)/iu;
const PREFIX_OR_SPEAKER_CHAT_STARTER_RE = /^(?:[@#$%&]|[\p{L}][\p{L}\p{M}0-9_ -]{1,28}:\s+)/iu;

function normalizeLexicalOcrLine(line) {
  return String(line || '').normalize('NFC').trim();
}

function stripEdgeMarks(line) {
  return normalizeLexicalOcrLine(line)
    .replace(/^[+•·@#*~\-|./\\[\]():!'"`<>_=,\s]+/, '')
    .replace(/[+•·@#*~\-|./\\[\]():!'"`<>_=,\s]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isChatStarterLine(line) {
  const t = normalizeLexicalOcrLine(line);
  if (!t) return false;
  const cleaned = stripEdgeMarks(t);
  if (STRONG_CHAT_STARTER_RE.test(t) || STRONG_CHAT_STARTER_RE.test(cleaned)) return true;
  if ((EXACT_CANONICAL_PAUSE_LABEL_RE.test(t) || EXACT_CANONICAL_PAUSE_LABEL_RE.test(cleaned) || isMenuControlClusterLine(cleaned) || PAUSE_UI_LABEL_PREFIX_RE.test(t) || PAUSE_UI_LABEL_PREFIX_RE.test(cleaned)) && !isLikelyProseSentence(t)) return false;
  return PREFIX_OR_SPEAKER_CHAT_STARTER_RE.test(t) || PREFIX_OR_SPEAKER_CHAT_STARTER_RE.test(cleaned);
}

const CONVERSATIONAL_PROSE_RE = /\b(?:WTS|WTB|LFG|QUEST\s+UPDATED|COMPLETE\s+THE\s+TRIAL|EARN\s+ASCENDANCY|YOU\s+HAVE\s+RECEIVED|AFTER\s+THAT|LAST\s+TIME|FROM\s+THE|DOES\s+ANYONE|HOW\s+TO|HEADING\s+LAST|AND\s+GET|TRY\s+CLICKING|LOOK\s+UNDER|I\s+(?:CHECKED|THINK|WANT|FINISHED|AM|WAS|JUST))\b/i;

function isMenuControlClusterLine(line) {
  const t = stripEdgeMarks(line);
  if (!t || CONVERSATIONAL_PROSE_RE.test(t)) return false;
  const upper = t.toUpperCase();
  let escHits = 0;
  for (const re of ESCAPE_MENU_MARKERS) {
    if (re.test(upper)) escHits += 1;
  }
  if ((/\b(?:GAME\s+PAUSED|PAUSED)\b/.test(upper) && escHits >= 1) || escHits >= 2) {
    // Reject natural chat sentences mentioning pause/menu words ("my game paused itself, hit resume twice")
    // while accepting merged OCR menu rows ("Game paused resume options", "PAUSED RESUME").
    const stripped = upper
      .replace(/\b(?:GAME\s+PAUSED|PAUSED|RESUME(?:\s+GAME)?|OPTIONS(?:\s+MENU)?|CHARACTER\s+SELECT(?:ION)?|EXIT\s+TO\s+LOG\s*IN|EXIT\s+PATH\s+OF\s+EXILE|(?:RETURN|RESPAWN)\s+TO\s+CHECKPOINT|MICROTRANSACTIONS)\b/g, ' ')
      .replace(/[^A-Z0-9]+/g, ' ').trim();
    return stripped.length === 0;
  }
  return false;
}

function isLikelyProseSentence(line) {
  const t = normalizeLexicalOcrLine(line);
  if (!t) return false;
  if (EXACT_CANONICAL_PAUSE_LABEL_RE.test(t) || isMenuControlClusterLine(t)) return false;
  if (CONVERSATIONAL_PROSE_RE.test(t)) return true;
  const words = t.split(/\s+/).filter(Boolean);
  const lowercaseWords = words.filter((w) => /^[a-z]{2,}[.,!?]?$/.test(w));
  // Natural chat sentences have multiple lowercase words (whereas PoE 2 UI menus/headers are Title/UPPER case).
  return lowercaseWords.length >= 3;
}

function isPauseUiCandidateLine(line) {
  const t = normalizeLexicalOcrLine(line);
  if (!t) return false;
  // 1. Exact canonical menu / partial-panel labels and merged menu clusters match in ANY capitalization before prose rejection.
  if (EXACT_CANONICAL_PAUSE_LABEL_RE.test(t) || isMenuControlClusterLine(t)) return true;
  if (isLikelyProseSentence(t)) return false;
  if (PAUSE_UI_LABEL_PREFIX_RE.test(t)) return true;
  const upper = t.toUpperCase();
  // 2. Multi-button Escape menu lines (require 2+ distinct menu controls so single-word chat fragments
  //    like "any options?" or "resume later" never block Auto-Pause).
  let escHits = 0;
  for (const re of ESCAPE_MENU_MARKERS) {
    if (re.test(upper)) escHits += 1;
  }
  if (escHits >= 2) return true;
  // 3. Uppercase World Map act headings (e.g. "ACT 1 THE GRELWOOD") or multi-token panel headers.
  if (/^ACT\s+[1-6]\s+[A-Z][A-Z'\s-]{2,32}$/.test(t)) return true;
  return /\b(?:GAME\s+PAUSED|ATLAS\s+(?:PASSIVE|SKILL)\s+TREE|ATLAS\s+PASSIVE|SHOW\s+POINTS\s+OF\s+INTEREST|REFUND\s+PASSIVES?|PASSI?[A-Z0-9]{1,4}\s+SKILLS?|PASSIVE\s+TREE)\b/i.test(upper);
}

function normalizePauseOcrRows(ocrInput, options = {}) {
  const imageSize = options?.imageSize || ocrInput?.imageSize || null;
  const rawRows = [];
  if (ocrInput && typeof ocrInput === 'object' && Array.isArray(ocrInput.lines) && ocrInput.lines.length) {
    for (const row of ocrInput.lines) {
      if (!row || typeof row.text !== 'string') continue;
      rawRows.push({ text: row.text, bounds: row.bounds || null });
    }
  } else {
    const text = typeof ocrInput === 'string' ? ocrInput : String(ocrInput?.text || '');
    for (const line of text.split(/\r?\n/)) {
      rawRows.push({ text: line, bounds: null });
    }
  }

  const kept = [];
  // Persist active spatial chat columns across the entire frame so interleaved HUD rows
  // in another column can be accepted cleanly without erasing left-column chat provenance.
  const chatColumns = [];
  let unlocatedChatActive = false;
  let ambiguousChatOverlap = false;
  let noisyMenuAmbiguous = false;
  const hasGeometry = Boolean(imageSize && Number(imageSize.width) > 0 && Number(imageSize.height) > 0);
  const isInBottomLeftChatRegion = (bounds) => Boolean(
    hasGeometry && bounds && Number.isFinite(bounds.x) && Number.isFinite(bounds.y) &&
    bounds.x < imageSize.width * 0.42 && bounds.y > imageSize.height * 0.45
  );
  const isAdjacentToChatColumn = (bounds, col) => {
    if (!col || !col.lastBounds || !bounds || !Number.isFinite(bounds.x) || !Number.isFinite(bounds.y)) return false;
    const last = col.lastBounds;
    const lastH = Number(last.height) || 18;
    const lastW = Number(last.width) || 0;
    const dy = bounds.y - last.y;
    const sameRowCont = Math.abs(dy) <= Math.max(14, lastH * 0.8) &&
      bounds.x >= last.x - 10 &&
      bounds.x <= last.x + lastW + 100;
    const alignedToColumn = Math.abs(bounds.x - last.x) < 120 || Math.abs(bounds.x - col.anchorX) < 120;
    const belowCont = alignedToColumn && dy >= -6 && dy <= Math.max(55, lastH * 3);
    return sameRowCont || belowCont;
  };
  const findMatchingChatColumn = (bounds) => {
    for (let i = chatColumns.length - 1; i >= 0; i -= 1) {
      if (isAdjacentToChatColumn(bounds, chatColumns[i])) return chatColumns[i];
    }
    return null;
  };
  const recordBoundedChatStarter = (bounds) => {
    const existing = findMatchingChatColumn(bounds);
    if (existing) {
      existing.lastBounds = bounds;
      return;
    }
    chatColumns.push({ anchorX: bounds.x, lastBounds: bounds });
  };

  for (const row of rawRows) {
    const rawTrimmed = String(row.text || '').trim();
    const t = normalizeLexicalOcrLine(row.text);
    // Never treat a blank separator line as proof that chat context ended.
    if (!t) continue;
    const rowHasBounds = Boolean(row.bounds && Number.isFinite(row.bounds.x) && Number.isFinite(row.bounds.y));
    const inChatRegion = isInBottomLeftChatRegion(row.bounds);
    const starter = isChatStarterLine(t);

    // 1. Bottom-left chat box region: never confirm pause; flag genuine UI overlaps as uncertain.
    if (inChatRegion) {
      if (!starter && isPauseUiCandidateLine(t)) {
        ambiguousChatOverlap = true;
      }
      if (starter) {
        recordBoundedChatStarter(row.bounds);
      } else {
        const col = findMatchingChatColumn(row.bounds);
        if (col) col.lastBounds = row.bounds;
      }
      continue;
    }

    // 2. Unequivocal chat starters (ignoring decorative UI prefixes like "@ SKILL POIéTS:", "# PASSIVE SKILLS", "II Weapon Set:").
    if (starter) {
      if (hasGeometry && rowHasBounds) {
        recordBoundedChatStarter(row.bounds);
      } else {
        unlocatedChatActive = true;
      }
      continue;
    }

    // 3. Spatial chat-column matching & degraded/text-only chat context protection:
    //    - Bounded rows adjacent to any active spatial chat column stay attributed to that chat column
    //      even when unrelated center/right HUD rows were interleaved earlier in OCR order.
    //    - Unbounded rows (plain-text fallback or missing '-' bounds) cannot prove separation once any
    //      chat starter has been seen, and mark unlocatedChatActive so later rows cannot claim separation either.
    //    - Independent bounded rows (when no unlocated chat is active) are accepted WITHOUT destroying chatColumns.
    if (hasGeometry && rowHasBounds) {
      const matchedCol = findMatchingChatColumn(row.bounds);
      if (matchedCol) {
        matchedCol.lastBounds = row.bounds;
        if (isPauseUiCandidateLine(t)) ambiguousChatOverlap = true;
        continue;
      }
      if (unlocatedChatActive) {
        if (isPauseUiCandidateLine(t)) ambiguousChatOverlap = true;
        continue;
      }
    } else if (unlocatedChatActive || chatColumns.length > 0) {
      unlocatedChatActive = true;
      if (isPauseUiCandidateLine(t)) ambiguousChatOverlap = true;
      continue;
    }

    // 4. Preserve genuine PoE 2 UI panel labels (e.g. "@ SKILL POIéTS:", "# PASSIVE SKILLS", "II Weapon Set:", "| GAME PAUSED", "GAME PAUSED.").
    const cleaned = stripEdgeMarks(t);
    if ((EXACT_CANONICAL_PAUSE_LABEL_RE.test(t) || EXACT_CANONICAL_PAUSE_LABEL_RE.test(cleaned) || isMenuControlClusterLine(cleaned) || PAUSE_UI_LABEL_PREFIX_RE.test(t) || PAUSE_UI_LABEL_PREFIX_RE.test(cleaned)) && !isLikelyProseSentence(t)) {
      kept.push(cleaned || rawTrimmed);
      continue;
    }

    // 5. Drop standalone conversational prose lines (including ALL-CAPS chat sentences that mention
    //    pause/menu words like "MY GAME PAUSED ITSELF, HIT RESUME TWICE" or "RESUME OPTIONS LATER").
    //    If a non-prose HUD/menu row carries a pause/menu keyword alongside extra non-chat HUD text
    //    (e.g. "GAME PAUSED THE GRELWOOD"), flag noisyMenuAmbiguous so Auto-Pause returns uncertain
    //    instead of blindly dispatching a pause key into an already-paused screen.
    if (isLikelyProseSentence(t)) {
      continue;
    }
    const upperLine = cleaned.toUpperCase();
    const mentionsMenuTerm = /\b(?:GAME\s+PAUSED|PAUSED)\b/.test(upperLine) || ESCAPE_MENU_MARKERS.some((re) => re.test(upperLine));
    if (mentionsMenuTerm && !EXACT_CANONICAL_PAUSE_LABEL_RE.test(cleaned) && !isMenuControlClusterLine(cleaned)) {
      const hasAllCapsChatWords = /\b(?:MY|ITSELF|TWICE|LATER|PLEASE|THANKS|SORRY|BRO|DUDE|LOL|LMAO|WAIT|WHY|DID|WAS|WERE|JUST|ALREADY|HOLD|STOP|HIT|PRESS|CLICK|TRY|CHECK|ANY|SOME)\b/.test(upperLine);
      if (!hasAllCapsChatWords) {
        noisyMenuAmbiguous = true;
      }
      continue;
    }
    kept.push(rawTrimmed);
  }
  return { kept, ambiguousChatOverlap, noisyMenuAmbiguous };
}

function detectPoe2PausedFromOcrText(ocrInput, options = {}) {
  if (!ocrInput || (typeof ocrInput !== 'string' && typeof ocrInput !== 'object')) {
    return { paused: false, reason: null };
  }
  const { kept: uiLines, ambiguousChatOverlap, noisyMenuAmbiguous } = normalizePauseOcrRows(ocrInput, options);
  const upperRows = uiLines.map((row) => String(row || '').replace(/\s+/g, ' ').trim().toUpperCase()).filter(Boolean);
  const nonChatNorm = upperRows.join(' ').trim();
  if (!nonChatNorm) {
    if (ambiguousChatOverlap) return { paused: false, uncertain: true, reason: 'chat-overlap-ambiguous' };
    if (noisyMenuAmbiguous) return { paused: false, uncertain: true, reason: 'noisy-menu-ambiguous' };
    return { paused: false, reason: null };
  }

  // 1. Explicit PoE2 pause banner
  if (/\bGAME\s+PAUSED\b/.test(nonChatNorm)) {
    return { paused: true, reason: 'game-paused-banner' };
  }

  // 2. Escape menu button cluster (require 2+ distinct menu items to avoid item-tooltip false positives)
  let escMatches = 0;
  for (const re of ESCAPE_MENU_MARKERS) {
    if (re.test(nonChatNorm)) escMatches += 1;
  }
  if (escMatches >= 2) {
    return { paused: true, reason: 'escape-menu' };
  }

  // 3. Explicit PAUSED word paired with at least one Escape menu button
  if (/\bPAUSED\b/.test(nonChatNorm) && escMatches >= 1) {
    return { paused: true, reason: 'paused-with-menu' };
  }
  // Standalone Escape menu labels alone ("PAUSED", "RESUME", "OPTIONS MENU",
  // "EXIT TO LOG IN", "CHARACTER SELECTION", "MICROTRANSACTIONS", etc.)
  // are ambiguous when neighboring menu rows are clipped by OCR -> return uncertain, never false!
  if (
    upperRows.some((row) =>
      /^(?:PAUSED|RESUME(?:\s+GAME)?|OPTIONS(?:\s+MENU)?|MICROTRANSACTIONS|CHARACTER\s+SELECT(?:ION)?|(?:RETURN|RESPAWN)\s+TO\s+CHECKPOINT|EXIT\s+TO\s+(?:CHARACTER\s+SELECT(?:ION)?|LOG\s*IN(?:\s+SCREEN)?)|EXIT\s+PATH\s+OF\s+EXILE(?:\s+2)?)$/.test(row)
    )
  ) {
    return { paused: false, uncertain: true, reason: 'escape-menu-partial' };
  }

  // 4. Full-screen solo pause trees & World Map (opening P or U pauses solo combat cleanly!)
  if (
    /\bATLAS\s+(?:PASSIVE|SKILL)\s+TREE\b|\bATLAS\s+PASSIVE\b/.test(nonChatNorm) ||
    (/\bATLAS\s+TREE\b/.test(nonChatNorm) && /\b(?:POINTS?|PASSIVE|SEARCH)\b|\b\d+\s*\/\s*\d+\b/.test(nonChatNorm))
  ) {
    return { paused: true, reason: 'atlas-tree' };
  }
  if (/\bATLAS\s+TREE\b/.test(nonChatNorm)) {
    return { paused: false, uncertain: true, reason: 'atlas-tree-partial' };
  }

  // Evaluate independent OCR rows so separate rows ("PASSIVE SKILLS" + "POINTS AVAILABLE")
  // never collide into "PASSIVE SKILLS POINTS" when joined across line boundaries, while still
  // rejecting single-row "Weapon Set Passive Skill Points" and Time-Lost Jewel "Passive Skills in Radius".
  const hasPassiveHeader = upperRows.some((row) =>
    /\bPASSI?[A-Z0-9]{1,4}\s+SKILLS?\b(?!\s+(?:POINTS?|IN\s+RADIUS)\b)|(?<!\bATLAS\s+)\bPASSIVE\s+TREE\b/.test(row)
  );
  const hasSkillPointsPanel = upperRows.some((row) => /\bSKILL\s+POI\S{0,4}TS?\b/.test(row) && !/\b(?:QUEST\s+REWARD|BOOK\s+OF\s+SPECIALISATION|PASSIVE\s+SKILL\s+POINTS?)\b/.test(row));
  const hasAscendancyPointsPanel = upperRows.some((row) => /\bASCENDANCY\s+POI\S{0,3}TS?\b/.test(row));
  // stripEdgeMarks strips trailing ')' from "I Weapon Set 6 (6)" -> "I WEAPON SET 6 (6", so ')' must be optional.
  // Recognize both Roman (I/II) and OCR numeric (1/2) Weapon Set headers and OCR '0' -> 'O'.
  const weaponSetRowRe = /\bWEAPON\s+SET(?:\s*:|\s+(?:1|2|I|II)\b|\s+\d+(?:\s*\([\dO]+\)?)?|\s*$)/;
  const passiveWeaponSetCountRowRe = /\b(?:1|2|I|II)\s+WEAPON\s+SET(?:\s*:)?\s+\d+(?:\s*\([\dO]+\)?)?/;
  const weaponSetRowCount = upperRows.filter((row) => weaponSetRowRe.test(row)).length;
  const hasWeaponSetPanel = weaponSetRowCount > 0;
  const hasDualWeaponSetRows =
    upperRows.some((row) => /\b(?:1|I)\s+WEAPON\s+SET\b/.test(row) && passiveWeaponSetCountRowRe.test(row)) &&
    upperRows.some((row) => /\b(?:2|II)\s+WEAPON\s+SET\b/.test(row) && passiveWeaponSetCountRowRe.test(row));
  const hasRefundPassives = upperRows.some((row) => /\bREFUND\s+PASSIVES?\b/.test(row));
  const hasPointsAvailable = upperRows.some((row) => /\bPOINTS?\s+AVAILABLE\b/.test(row));
  const hasSearchHere = upperRows.some((row) => /\bSEARCH\s+HERE\b/.test(row));

  const distinctPanelHits =
    Number(hasSkillPointsPanel) +
    Number(hasAscendancyPointsPanel) +
    Number(hasWeaponSetPanel) +
    Number(hasRefundPassives);
  const totalPanelHits = distinctPanelHits + Number(hasPointsAvailable) + Number(hasSearchHere);

  if (
    (hasPassiveHeader && totalPanelHits >= 1) ||
    hasDualWeaponSetRows ||
    (distinctPanelHits >= 2 && (hasWeaponSetPanel || hasRefundPassives || hasSearchHere))
  ) {
    return { paused: true, reason: 'passive-tree' };
  }
  if (
    hasPassiveHeader ||
    hasRefundPassives ||
    hasWeaponSetPanel ||
    hasSkillPointsPanel ||
    hasAscendancyPointsPanel ||
    hasPointsAvailable ||
    distinctPanelHits >= 2 ||
    (distinctPanelHits >= 1 && hasSearchHere)
  ) {
    return { paused: false, uncertain: true, reason: 'passive-tree-partial' };
  }

  const hasStandaloneWorldTab = upperRows.some((row) => /^WORLD(?:\s+MAP)?$/.test(row));
  const hasStandaloneQuestsTab = upperRows.some((row) => /^QUESTS$/.test(row));
  const hasWorldQuestsHeader = upperRows.some((row) => /^WORLD(?:\s+MAP)?\s+QUESTS$/.test(row));
  if (
    hasWorldQuestsHeader ||
    (hasStandaloneWorldTab && hasStandaloneQuestsTab) ||
    /\bSHOW\s+POINTS\s+OF\s+INTEREST\b/.test(nonChatNorm) ||
    (/\bACT\s+1\b/.test(nonChatNorm) && /\bACT\s+2\b/.test(nonChatNorm) && /\b(?:WORLD|QUESTS|ACT\s+3|WAYPOINT)\b/.test(nonChatNorm))
  ) {
    return { paused: true, reason: 'world-map' };
  }
  if (upperRows.some((row) => /^WORLD\s+MAP$/.test(row))) {
    return { paused: false, uncertain: true, reason: 'world-map-partial' };
  }

  if (ambiguousChatOverlap) {
    return { paused: false, uncertain: true, reason: 'chat-overlap-ambiguous' };
  }
  if (noisyMenuAmbiguous) {
    return { paused: false, uncertain: true, reason: 'noisy-menu-ambiguous' };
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

// Headings of the panels that Escape closes instead of opening the game menu. Two panels side by side can be read as
// one line. The text around a heading never counts: an item, the zone guide or the chat can mention a stash as well.
const GAME_PANEL_TITLES = [
  'INVENTORY', 'GUILD STASH', 'STASH', 'PURCHASE ITEMS', 'SELL ITEMS', 'CURRENCY EXCHANGE', 'REFORGING BENCH',
  'SALVAGE BENCH', 'SKILL GEMS', 'CHARACTER', 'SOCIAL', 'COSMETICS',
];
const GAME_PANEL_ROW_RE = new RegExp(`^(?:(?:${GAME_PANEL_TITLES.join('|').replace(/ /g, '\\s+')})(?:\\s+|$))+$`);

/**
 * The first game panel whose heading stands on a line of its own, or null. Windows often reads the heading after the
 * chat and after the item under the cursor, so what comes before it says nothing.
 * When OCR rows include spatial bounds and imageSize, rows inside the bottom-left chat box are excluded.
 */
function findOpenGamePanel(ocrInput, options = {}) {
  const imageSize = options?.imageSize || ocrInput?.imageSize || null;
  const hasGeometry = Boolean(imageSize && Number(imageSize.width) > 0 && Number(imageSize.height) > 0);
  const isInBottomLeftChatRegion = (bounds) => Boolean(
    hasGeometry && bounds && Number.isFinite(bounds.x) && Number.isFinite(bounds.y) &&
    bounds.x < imageSize.width * 0.42 && bounds.y > imageSize.height * 0.45
  );
  let rows;
  if (ocrInput && typeof ocrInput === 'object' && Array.isArray(ocrInput.lines) && ocrInput.lines.length) {
    rows = ocrInput.lines
      .filter((row) => row && typeof row.text === 'string' && !isInBottomLeftChatRegion(row.bounds))
      .map((row) => row.text);
  } else {
    const text = typeof ocrInput === 'string' ? ocrInput : String(ocrInput?.text || '');
    rows = text.split(/\r?\n/);
  }
  for (const row of rows) {
    const heading = stripEdgeMarks(row);
    // The game writes its headings with capitals; "stash" or "my stash" in small letters is somebody's sentence.
    if (/^[A-Z]/.test(heading) && GAME_PANEL_ROW_RE.test(heading.toUpperCase())) return heading.toUpperCase();
  }
  return null;
}

/**
 * Detects whether Path of Exile 2 currently has a left-side or full-screen UI panel open
 * (Stash, Vendor/Merchant, Salvage, Reforge, Currency Exchange, Trade, World Map,
 * Character Sheet, Skills, Passive/Atlas Tree, Social, Cosmetics) so the top-left
 * Zone Guide can automatically collapse into a slim single-row bar out of the way!
 */
function detectPoe2LeftPanelFromOcrText(ocrInput, options = {}) {
  if (!ocrInput || (typeof ocrInput !== 'string' && typeof ocrInput !== 'object')) {
    return { open: false, panel: null };
  }
  const ocrText = typeof ocrInput === 'object'
    ? normalizePauseOcrRows(ocrInput, options).kept.join(' ')
    : ocrInput;
  const norm = String(ocrText || '').replace(/\s+/g, ' ').trim().toUpperCase();
  if (!norm) return { open: false, panel: null };

  // 1. Check specific Stash / Vendor / Bench panels BEFORE generic Inventory so screens
  //    showing both STASH and INVENTORY classify specifically as 'stash' / 'vendor-or-bench'.
  if (/\b(?:GUILD\s+)?STASH\b/.test(norm)) {
    return { open: true, panel: 'stash' };
  }
  if (/\b(?:PURCHASE\s+ITEMS|SELL\s+ITEMS|CURRENCY\s+EXCHANGE|REFORGING\s+BENCH|SALVAGE\s+BENCH)\b/.test(norm)) {
    return { open: true, panel: 'vendor-or-bench' };
  }
  if (/\bINVENTORY\b/.test(norm)) {
    return { open: true, panel: 'stash-or-inventory' };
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

/**
 * Computes resolution-independent crop regions for PoE 2 Auto-Pause & panel detection
 * (pause banner / Escape menu center + left Stash/Vendor/Passive header + right Inventory header).
 * Excludes the bottom-left chat box and bottom combat skill/flask/loot bars.
 * Uses height-anchored 16:9 reference width so 21:9 (3440x1440) and 32:9 (5120x1440)
 * ultrawide displays stay tightly targeted without cropping UI headers.
 */
function computeAutoPauseCropRects(width, height) {
  const w = Math.floor(Number(width));
  const h = Math.floor(Number(height));
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 64 || h < 64) return null;
  const refW = Math.min(w, Math.round((h * 16) / 9));

  const pauseW = Math.min(w, Math.max(120, Math.round(refW * 0.68)));
  const pauseX = Math.max(0, Math.min(w - pauseW, Math.round((w - pauseW) / 2)));
  const pauseY = Math.max(0, Math.round(h * 0.04));
  const pauseH = Math.min(h - pauseY, Math.max(120, Math.round(h * 0.72)));

  const leftW = Math.min(w, Math.max(100, Math.round(Math.min(w * 0.42, Math.max(w * 0.24, refW * 0.45)))));
  const leftH = Math.min(h, Math.max(80, Math.round(h * 0.34)));

  const rightW = Math.min(w, Math.max(80, Math.round(Math.min(w * 0.30, Math.max(w * 0.20, refW * 0.32)))));
  const rightX = Math.max(0, w - rightW);
  const rightH = Math.min(h, Math.max(64, Math.round(h * 0.22)));

  return {
    pauseBanner: { x: pauseX, y: pauseY, width: pauseW, height: pauseH },
    leftPanel: { x: 0, y: 0, width: leftW, height: leftH },
    rightPanel: { x: rightX, y: 0, width: rightW, height: rightH },
  };
}

module.exports = {
  isSafeTownOrHideout,
  normalizePauseKey,
  detectPoe2PausedFromOcrText,
  detectPoe2LeftPanelFromOcrText,
  findOpenGamePanel,
  computeAutoPauseCropRects,
};

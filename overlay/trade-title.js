'use strict';

const TRADE_TITLE_RE = /^(?:Trade\s*[-–—]\s*Path of Exile(?: 2)?|Path of Exile\s*2?\s*Trade)(?:\s+and\s+\d+\s+more\s+pages?)?(?=\s*(?:$|[|–—-]))/i;

module.exports = { TRADE_TITLE_RE };

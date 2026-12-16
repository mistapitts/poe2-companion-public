const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');
const { StringDecoder } = require('string_decoder');
const { parseVerisiumLine } = require('./verisium-tracker');

const DEFAULT_CLIENT_LOG_PATHS = [
  'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Path of Exile 2\\logs\\Client.txt',
  'D:\\SteamLibrary\\steamapps\\common\\Path of Exile 2\\logs\\Client.txt',
  'E:\\SteamLibrary\\steamapps\\common\\Path of Exile 2\\logs\\Client.txt',
  'F:\\SteamLibrary\\steamapps\\common\\Path of Exile 2\\logs\\Client.txt',
  'C:\\Program Files (x86)\\Grinding Gear Games\\Path of Exile 2\\logs\\Client.txt',
  'C:\\Program Files\\Grinding Gear Games\\Path of Exile 2\\logs\\Client.txt',
  'D:\\Games\\Path of Exile 2\\logs\\Client.txt',
];

// Real Path of Exile 2 Client.txt patterns (verified against live PoE2 Client.txt!)
const LOADING_SCREEN_ZONE_RE = /^\[LOADING SCREEN\]\s*\(([^)\r\n]+)\)\s*Duration/i;
const SCENE_SOURCE_ZONE_RE = /^\[SCENE\]\s*Set Source\s*\[([^\]\r\n]+)\]/i;
const ENTERED_ZONE_RE = /^:\s*You have entered ([^.\r\n]+)\./i;
const LEVEL_UP_CHAR_RE = /^:\s*([^\s:(\r\n]+)\s*\(([^)\r\n]+)\)\s+is now level\s+(\d+)/i;

const IGNORED_SCENE_NAMES = new Set([
  '(null)',
  'null',
  '(unknown)',
  'unknown',
  'login',
  'character select',
  'character selection',
  'title',
  'world map',
  'act 1',
  'act 2',
  'act 3',
  'act 4',
  'act 5',
  'act 6',
  'cruel',
  'interlude',
  'endgame',
  'atlas',
]);

// Area code fallback for any zones that only emit Generating level X area "..."
const AREA_CODE_MAP = {
  G1_1: 'The Riverbank',
  G1_town: 'Clearfell Encampment',
  G1_2: 'Clearfell',
  G1_3: 'Mud Burrow',
  G1_4: 'The Grelwood',
  G1_5: 'The Red Vale',
  G1_6: 'The Grim Tangle',
  G1_7: 'Cemetery of the Eternals',
  G1_8: 'The Hunting Grounds',
  G1_9: 'Freythorn',
  G1_11: 'Ogham Farmlands',
  G1_12: 'Ogham Village',
  G1_13_1: 'The Manor Ramparts',
  G1_13_2: 'Ogham Manor',
  G2_town: 'The Ardura Caravan',
  G3_town: 'Ziggurat Encampment',
};
const GEN_AREA_RE = /Generating level\s+(\d+)\s+area\s+"([^"]+)"/i;

const WHISPER_FROM_RE = /^@From\s+(?:<[^>]+>\s+)?([^:\s/\\@]+?):\s*(.+)$/i;
const WHISPER_TO_RE = /^@To\s+(?:<[^>]+>\s+)?([^:\s/\\@]+?):\s*(.+)$/i;
const TRADE_TELEPORT_RE = /^:\s*You have entered [^\r\n]*Hideout\b/i;
const TRADE_WHISPER_RE = /I would like to buy your (.+?)(?: listed for ([^(\r\n]+?))?(?: in ([^(\r\n]+?))?(?:\s*\(stash tab "([^"]+)"; position: left (\d+), top (\d+)\))?\.?$/i;

// System & authentic NPC/Boss dialogue quest & permanent-buff detectors (strictly ignores player chat #, $, %, &, @)
const CLIENT_LOG_HEADER_RE = /^\d{4}\/\d{2}\/\d{2}\s+\d{2}:\d{2}:\d{2}\s+\d+(?:\s+[0-9a-f]+)?\s+\[INFO Client \d+\]\s*(.+)$/i;
const PASSIVE_BOOK_GRANT_RE = /^:\s*You have received\s+2\s+(?:Weapon Set\s+)?Passive Skill Points\.?$/i;

// Only combat quest zones where the +2 book drops directly (town turn-in books prompt the user to confirm so using a saved book in town never mischecks the wrong quest!)
const PASSIVE_BOOK_COMBAT_ZONE_TO_REWARD = {
  'hunting grounds': 'a1_crowbell_sp',
  'the hunting grounds': 'a1_crowbell_sp',
  'keth': 'a2_kabala_sp',
  'jungle ruins': 'a3_silverfist_sp',
  'aggorat': 'a3_sacrificial_sp',
  'trial of the ancestors': 'a4_hinekora_sp',
  'the grand arena': 'a5_thrax_sp',
  'grand arena': 'a5_thrax_sp',
  'den of pleasure': 'a5_armando_sp',
  "oriana's dream": 'a6_oriana_sp',
  'nexus of nightmare': 'a6_the_beast_sp',
};

const QUEST_DIALOGUE_RULES = [
  {
    re: /^(?:Jamanra,\s*the Risen King:\s*We will finish this,\s*but not today\.|Sekhema Asala:\s*(?:This is no natural sandstorm!.*|.*return to the caravan and entreat Zarka.*))/i,
    allowedZones: ['the halani gates'],
    completedZone: 'The Halani Gates',
    nextZone: 'Keth',
    reason: 'Jamanra retreated at The Halani Gates',
  },
  {
    re: /^(?:Count Geonor|The Hooded One):\s*(?:.*(?:the wolf is slain|Geonor is dead|Count is dead|travel east to the Vastiri|to the Vastiri Desert).*)/i,
    allowedZones: ['ogham manor'],
    completedZone: 'Ogham Manor',
    nextZone: 'The Ardura Caravan',
    reason: 'Defeated Count Geonor in Ogham Manor',
  },
  {
    re: /^(?:Sekhema Asala|The Hooded One):\s*(?:.*(?:Jamanra is no more|Risen King has fallen|the Dreadnought is).*)/i,
    allowedZones: ['dreadnought', 'dreadnought vanguard'],
    completedZone: 'Dreadnought',
    nextZone: 'Ziggurat Encampment',
    reason: 'Defeated Jamanra, the Abomination',
  },
  {
    re: /^Doryani:\s*(?:.*(?:I yield|Stay your hand|enough,\s*exile).*)/i,
    allowedZones: ['the black chambers', 'black chambers'],
    completedZone: 'The Black Chambers',
    nextZone: 'Kingsmarch',
    reason: 'Defeated Doryani in The Black Chambers',
  },
];

function extractClientLogPayload(line) {
  const s = String(line || '').trim();
  if (!s) return '';
  const m = s.match(CLIENT_LOG_HEADER_RE);
  if (m) return m[1].trim();
  // If line has a bracketed engine prefix without standard timestamp, split on FIRST '] ' (never lastIndexOf!)
  if (s.startsWith('[')) {
    const idx = s.indexOf('] ');
    if (idx >= 0) return s.slice(idx + 2).trim();
  }
  return '';
}

function parseQuestAndBuffEventLine(line, currentZone = '') {
  const payload = extractClientLogPayload(line);
  if (!payload) return null;
  // Strictly reject player chat channels (# global, $ trade, % party, & guild, @ whisper)
  if (/^[#$%&@]/.test(payload)) return null;

  const zKey = String(currentZone || '').trim().toLowerCase();

  if (PASSIVE_BOOK_GRANT_RE.test(payload)) {
    const rewardId = PASSIVE_BOOK_COMBAT_ZONE_TO_REWARD[zKey] || null;
    if (rewardId) {
      return {
        kind: 'reward',
        rewardId,
        zone: currentZone || '',
        label: '+2 Passive Skill Points',
      };
    }
    return {
      kind: 'reward-prompt',
      zone: currentZone || '',
      label: '+2 Passive Skill Points',
    };
  }

  // Authentic NPC/Boss dialogue never starts with ':'
  if (payload.startsWith(':')) return null;
  for (const rule of QUEST_DIALOGUE_RULES) {
    if (rule.re.test(payload)) {
      if (Array.isArray(rule.allowedZones) && rule.allowedZones.length) {
        if (!zKey || !rule.allowedZones.includes(zKey)) continue;
      }
      return {
        kind: 'quest-complete',
        completedZone: rule.completedZone,
        nextZone: rule.nextZone,
        zone: currentZone || rule.completedZone,
        reason: rule.reason,
      };
    }
  }
  return null;
}

function findClientLogPath(customPath = '', runningExePath = '') {
  if (customPath && fs.existsSync(customPath)) return customPath;
  if (runningExePath) {
    const fromProc = path.join(path.dirname(runningExePath), 'logs', 'Client.txt');
    if (fs.existsSync(fromProc)) return fromProc;
  }
  for (const candidate of DEFAULT_CLIENT_LOG_PATHS) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function parseZoneFromLine(line) {
  const payload = extractClientLogPayload(line);
  if (!payload) return null;
  // Strictly ignore player chat channels so nobody in global/trade/whisper chat can spoof a town or zone!
  if (/^[#$%&@]/.test(payload)) return null;

  const ls = payload.match(LOADING_SCREEN_ZONE_RE);
  if (ls) {
    const z = ls[1].trim();
    if (z && !IGNORED_SCENE_NAMES.has(z.toLowerCase())) return z;
  }

  const sc = payload.match(SCENE_SOURCE_ZONE_RE);
  if (sc) {
    const z = sc[1].trim();
    if (z && !IGNORED_SCENE_NAMES.has(z.toLowerCase())) return z;
  }

  const ent = payload.match(ENTERED_ZONE_RE);
  if (ent) {
    const z = ent[1].trim();
    if (z && !IGNORED_SCENE_NAMES.has(z.toLowerCase())) return z;
  }

  // Note: Do NOT emit zones from raw "Generating level X area 'G1_12'" internal IDs!
  // GGG renumbers internal area IDs (e.g. G1_12 is Freythorn, not Ogham Village), and PoE 2
  // always logs the exact English zone name via [SCENE] Set Source [...] and [LOADING SCREEN] (...) immediately after.
  return null;
}

function parseCharacterLevelLine(line) {
  const payload = extractClientLogPayload(line);
  if (!payload || /^[#$%&@]/.test(payload)) return null;
  const m = payload.match(LEVEL_UP_CHAR_RE);
  if (!m) return null;
  return {
    name: m[1].trim(),
    className: m[2].trim(),
    level: Number(m[3]),
  };
}

function parseWhisperLine(line) {
  const payload = extractClientLogPayload(line);
  if (!payload) return null;
  const m = payload.match(WHISPER_FROM_RE);
  if (!m) return null;
  const sender = m[1].trim();
  if (!sender || sender.length > 32 || /[\r\n\s/\\]/.test(sender)) return null;
  const message = m[2].trim();
  const tradeMatch = message.match(TRADE_WHISPER_RE);
  return {
    sender,
    message,
    isTrade: Boolean(tradeMatch),
    item: tradeMatch ? tradeMatch[1].trim() : null,
    price: tradeMatch && tradeMatch[2] ? tradeMatch[2].trim() : null,
    league: tradeMatch && tradeMatch[3] ? tradeMatch[3].trim() : null,
    stashTab: tradeMatch && tradeMatch[4] ? tradeMatch[4].trim() : null,
    stashPos: tradeMatch && tradeMatch[5] ? { left: Number(tradeMatch[5]), top: Number(tradeMatch[6]) } : null,
    timestamp: new Date().toISOString(),
  };
}

function parseOutgoingTradeActionLine(line) {
  const payload = extractClientLogPayload(line);
  if (!payload) return null;
  const toMatch = payload.match(WHISPER_TO_RE);
  if (toMatch) {
    const msg = toMatch[2].trim();
    if (TRADE_WHISPER_RE.test(msg) || /would like to buy/i.test(msg)) {
      return { type: 'whisper-sent', target: toMatch[1].trim(), message: msg };
    }
  }
  if (TRADE_TELEPORT_RE.test(payload)) {
    return { type: 'hideout-teleport', line: payload };
  }
  return null;
}

class ClientLogWatcher extends EventEmitter {
  constructor(customPath = '', getRunningExeFn = null) {
    super();
    this.customPath = customPath;
    this.getRunningExeFn = getRunningExeFn;
    this.filePath = null;
    this.offset = 0;
    this.timer = null;
    this.currentZone = null;
    this.character = null; // { name, className, level }
  }

  async _resolveFilePath() {
    let exePath = '';
    if (typeof this.getRunningExeFn === 'function') {
      try {
        exePath = await this.getRunningExeFn();
      } catch {
        exePath = '';
      }
    }
    return findClientLogPath(this.customPath, exePath);
  }

  _readTailAndParse(filePath) {
    try {
      const stat = fs.statSync(filePath);
      // Read last 512 KB so we still find the active zone & latest character level even after hours of alt-tabbing
      const startPos = Math.max(0, stat.size - 524288);
      const fd = fs.openSync(filePath, 'r');
      const buf = Buffer.alloc(stat.size - startPos);
      fs.readSync(fd, buf, 0, buf.length, startPos);
      fs.closeSync(fd);
      this.offset = stat.size;
      this._parseChunk(buf.toString('utf8'), true);
    } catch {
      this.offset = 0;
    }
  }

  async start() {
    this.stop();
    this.filePath = await this._resolveFilePath();
    if (this.filePath) {
      this._readTailAndParse(this.filePath);
    }
    this.timer = setInterval(() => this._poll(), 1200);
  }

  setPath(newPath) {
    this.customPath = newPath;
    this.start();
  }

  async _poll() {
    if (this._polling) return;
    this._polling = true;
    try {
      if (!this.filePath || !fs.existsSync(this.filePath)) {
        const discovered = await this._resolveFilePath();
        if (discovered) {
          this.filePath = discovered;
          this._readTailAndParse(discovered);
        }
        return;
      }

      const stat = await fs.promises.stat(this.filePath);
      if (stat.size < this.offset) {
        // Log rotated/truncated: start from tail if already large, or 0 if small
        this.offset = Math.max(0, stat.size - 256 * 1024);
        this._lineRemainder = '';
        this._utf8Decoder = new StringDecoder('utf8');
      }
      if (stat.size === this.offset) return;

      // Bounded async chunk read (max 1 MB per tick) so large appends never block Electron's event loop!
      const MAX_POLL_CHUNK_BYTES = 1024 * 1024;
      const toRead = Math.min(MAX_POLL_CHUNK_BYTES, stat.size - this.offset);
      const buf = Buffer.allocUnsafe(toRead);
      const fh = await fs.promises.open(this.filePath, 'r');
      let bytesRead = 0;
      try {
        const res = await fh.read(buf, 0, toRead, this.offset);
        bytesRead = res.bytesRead || 0;
      } finally {
        await fh.close();
      }
      if (bytesRead <= 0) return;
      this.offset += bytesRead;
      if (!this._utf8Decoder) this._utf8Decoder = new StringDecoder('utf8');
      const combined = (this._lineRemainder || '') + this._utf8Decoder.write(buf.subarray(0, bytesRead));
      const lines = combined.split(/\r?\n/);
      // Keep any incomplete trailing line until the next write finishes it (prevents split whispers!)
      this._lineRemainder = lines.pop() || '';
      if (lines.length) this._parseChunk(lines.join('\n'), false);
    } catch {
      // Ignore transient lock
    } finally {
      this._polling = false;
    }
  }

  _parseChunk(text, initial) {
    let lastZone = null;
    let lastChar = null;
    let runningZone = this.currentZone || '';
    let runningChar = this.character || null;
    const deferredVerisium = [];
    const deferredQuest = [];

    for (const line of text.split(/\r?\n/)) {
      const zone = parseZoneFromLine(line);
      if (zone) {
        lastZone = zone;
        runningZone = zone;
      }

      const ch = parseCharacterLevelLine(line);
      if (ch) {
        lastChar = ch;
        runningChar = ch;
      }

      if (!initial) {
        const whisper = parseWhisperLine(line);
        if (whisper) {
          this.emit('whisper', whisper);
        }
        const outAction = parseOutgoingTradeActionLine(line);
        if (outAction) {
          this.emit('trade-action', outAction);
        }
        if (line.includes('Farrow:')) {
          const verisiumEv = parseVerisiumLine(line, runningZone);
          if (verisiumEv) {
            deferredVerisium.push({ ...verisiumEv, characterName: runningChar?.name || '' });
          }
        }
        const questEv = parseQuestAndBuffEventLine(line, runningZone);
        if (questEv) {
          deferredQuest.push({ ...questEv, characterName: runningChar?.name || '' });
        }
      }
    }

    // Emit character & zone identity updates BEFORE flushing quest/verisium events from the same chunk!
    if (lastChar) {
      const changed =
        !this.character ||
        this.character.name !== lastChar.name ||
        this.character.className !== lastChar.className ||
        this.character.level !== lastChar.level;
      if (changed) {
        this.character = lastChar;
        this.emit('character', { ...lastChar, initial });
      }
    }

    if (lastZone && lastZone !== this.currentZone) {
      this.currentZone = lastZone;
      this.emit('zone', { zone: lastZone, initial });
    }

    for (const vEv of deferredVerisium) {
      this.emit('verisium', vEv);
    }
    for (const qEv of deferredQuest) {
      this.emit('quest-progress', qEv);
    }
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

module.exports = {
  ClientLogWatcher,
  findClientLogPath,
  parseZoneFromLine,
  parseCharacterLevelLine,
  parseWhisperLine,
  parseOutgoingTradeActionLine,
  parseQuestAndBuffEventLine,
};

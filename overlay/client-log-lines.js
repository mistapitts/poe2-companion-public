// What the lines of Path of Exile 2's Client.txt mean. Shared by the live watcher and the Verisium
// history scan, so both always agree on who is playing and where.

// Engine messages, with or without the timestamp. DEBUG is trusted only for the generated area ID.
const ENGINE_LINE_RE = /^(?:\d{4}\/\d{2}\/\d{2}\s+\d{2}:\d{2}:\d{2}(?:\s+\d+(?:\s+[0-9a-f]+)?)?\s+)?\[(INFO|DEBUG) Client \d+\]\s*(.+)$/i;
// Global, trade, party, guild and whisper text. Players can type anything there, so it proves nothing.
const PLAYER_CHAT_RE = /^[#$%&@]/;

// A zone label may itself end in parentheses, e.g. Ziggurat Encampment (Past).
const LOADING_SCREEN_RE = /^\[LOADING SCREEN\]\s*\(([^()\r\n]+(?:\([^()\r\n]+\))?)\)\s*Duration/i;
const SCENE_RE = /^\[SCENE\]\s*Set Source\s*\[([^\]\r\n]+)\]/i;
const ENTERED_RE = /^:\s*You have entered ([^.\r\n]+)\./i;
const LEVEL_UP_RE = /^:\s*([^\s:(\r\n]+)\s*\(([^)\r\n]+)\)\s+is now level\s+(\d+)/i;
const OTHER_PLAYER_RE = /^:\s*(\S+)\s+has (?:joined|left) the area\b/i;

// The game connects to the login server when it starts and every time the player returns to character
// select, e.g. "Async connecting to lon01.login.pathofexile2.com:21269".
const LOGGED_OUT_RE = new RegExp(`^(?:\\[[^\\]]+\\]\\s*)?(?:${[
  'Async connecting to \\S',
  'Connect(?:ing|ed) to (?:login server|\\S*\\blogin\\b)',
  'Abnormal disconnect',
  'Disconnected from (?:game|instance)',
  'Returning to (?:login|character select)',
  'Logged out',
].join('|')})`, 'i');

// What the other game clients write for a level-up and before a whisper: German, Spanish, French, Portuguese, Russian,
// Korean, Japanese, Traditional Chinese and Thai. The wording is that of the Exiled Exchange 2 language files.
const FOREIGN_LEVEL_UP_RE = new RegExp(`^:\\s*\\S+\\s*\\([^)]+\\)\\s*(?:${[
  'ist jetzt Stufe \\d', 'es ahora nivel \\d', 'vient de passer au niveau \\d', 'chegou ao nível \\d', 'достигает \\d+ уровня',
  '의 레벨이 \\d', 'は現在レベル\\s*\\d', '現在等級 \\d', 'ขึ้นเลเวล \\d',
].join('|')})`, 'i');
const FOREIGN_WHISPER_RE = /^@(?:Von|An|De|Para|À|От кого|Кому|수신|발신|差出人|宛先|來自|向|จาก|ถึง)\s[^:]+:/;
const ENGLISH_WHISPER_RE = /^@(?:From|To)\s/;

const LOGGED_OUT_SCENES = new Set([
  'login', 'character select', 'characterselect', 'character selection', 'characterselection', 'selectcharacter', 'title',
]);
const SCENES_WITHOUT_ZONE = new Set([
  ...LOGGED_OUT_SCENES, '(null)', 'null', '(unknown)', 'unknown', 'world map', 'act 1', 'act 2', 'act 3', 'act 4', 'act 5', 'act 6',
  'cruel', 'interlude', 'endgame', 'atlas',
]);

/** When a line was written, as text that sorts by time ("2026/12/22 10:00:00"), or ''. */
function readLogTime(line) {
  return String(line || '').match(/^\s*(\d{4}\/\d{2}\/\d{2}\s\d{2}:\d{2}:\d{2})\b/)?.[1] || '';
}

/** The message of an engine line, or '' for anything else. */
function readLogMessage(line) {
  const match = String(line || '').trim().match(ENGINE_LINE_RE);
  if (!match) return '';
  const message = match[2].trim();
  return /^INFO$/i.test(match[1]) || /^(?:\[.+?\]\s*)?Generating level \d+ area "[^"]+"/i.test(message) ? message : '';
}

function readScene(message) {
  return (message.match(LOADING_SCREEN_RE) || message.match(SCENE_RE) || message.match(ENTERED_RE))?.[1].trim() || '';
}

/**
 * The zone a message says the player is in now, or ''. Internal area codes ("Generating level 5 area
 * "G1_12"") are not used: they get renumbered, and the English zone name always follows.
 */
function readZone(message) {
  const scene = readScene(message);
  if (/^(?:Past Ziggurat Encampment|Ziggurat Encampment (?:- Past|\(The Past\)))$/i.test(scene)) return 'Ziggurat Encampment (Past)';
  return SCENES_WITHOUT_ZONE.has(scene.toLowerCase()) ? '' : scene;
}

function isLoggedOut(message) {
  return LOGGED_OUT_RE.test(message) || LOGGED_OUT_SCENES.has(readScene(message).toLowerCase());
}

function readLevelUp(message) {
  const m = message.match(LEVEL_UP_RE);
  return m ? { name: m[1].trim(), className: m[2].trim(), level: Number(m[3]) } : null;
}

/** True for a line that only an English client writes, false for one that only another client writes, otherwise null. */
function isEnglishClient(message) {
  if (ENTERED_RE.test(message) || LEVEL_UP_RE.test(message) || ENGLISH_WHISPER_RE.test(message)) return true;
  // Every English area name is plain ASCII.
  if (FOREIGN_LEVEL_UP_RE.test(message) || FOREIGN_WHISPER_RE.test(message) || /[^\x00-\x7f]/.test(readScene(message))) return false;
  return null;
}

/**
 * Follows which character is being played. The log only names it when it levels up, so after every
 * return to character select it is unknown until the next level-up.
 *
 * Other players' level-ups look exactly the same. Nobody can change character without logging in again, so
 * of several names since one login only one is the player's: never one that joins or leaves the area, rather
 * one that `isOwn` (a saved build on this PC) or `lastKnown` (played before) knows, otherwise the first.
 *
 * After the next login the player may be on one of those other characters, for example with a second account. It counts
 * again when it `isOwn` or levels up in two areas without joining or leaving one. Until then nobody is named.
 */
class CharacterTracker {
  constructor({ lastKnown = '', isOwn = () => false } = {}) {
    this.character = null; // { name, className, level }
    this._lastKnown = String(lastKnown || '').toLowerCase();
    this._isOwn = isOwn;
    this.otherPlayers = new Set(); // lower-case names that joined or left an area since the last login
    this._othersBefore = new Set(); // those of earlier logins
    this.everAround = new Set(); // and all of them, also those that turned out to be the player's
    this._levelUps = new Map(); // the latest per lower-case name since the last login, without other players
    this._levelUpTimes = new Map(); // when they were written
    this._area = { name: '', count: 0 }; // where the player is, and how many times that changed
    this._doubtful = new Map(); // names of `_othersBefore` that levelled up in this login, with `_area.count` then
    this.notPlayingBefore = []; // `notPlaying` when the login before this one ended
    this.playerBefore = ''; // and who was playing then
  }

  /** Lower-case names that joined or left an area in this or an earlier login. */
  get strangers() {
    return [...new Set([...this.otherPlayers, ...this._othersBefore])];
  }

  /** When the log wrote the level-up that `character` comes from. */
  get characterTime() {
    return this._levelUpTimes.get(this.character?.name.toLowerCase()) || '';
  }

  /** Lower-case names the log showed that are not the player's. */
  get notPlaying() {
    const names = new Set([...this.strangers, ...this._levelUps.keys()]);
    if (this.character) names.delete(this.character.name.toLowerCase());
    return [...names];
  }

  _pickPlayer() {
    const all = [...this._levelUps.values()];
    if (all.length < 2) return all[0] || null;
    const own = all.filter(({ name }) => this._isOwn(name));
    if (own.length === 1) return own[0];
    const candidates = own.length ? own : all;
    return candidates.find(({ name }) => name.toLowerCase() === this._lastKnown) || candidates[0];
  }

  _isStillOther(name) {
    if (this.otherPlayers.has(name)) return true;
    if (!this._othersBefore.has(name)) return false;
    if (!this._doubtful.has(name)) this._doubtful.set(name, this._area.count);
    if (!this._isOwn(name) && this._doubtful.get(name) === this._area.count) return true;
    this._othersBefore.delete(name);
    return false;
  }

  /**
   * `time` is when the message was written.
   * Returns 'logged-out', 'named' (also for every further level-up), 'mistaken' (it was another player and
   * nobody else is known) or, when nothing changed, ''.
   */
  read(message, time = '') {
    if (isLoggedOut(message)) {
      this.playerBefore = this.character?.name || '';
      if (this.character) this._lastKnown = this.character.name.toLowerCase();
      this.notPlayingBefore = this.notPlaying;
      this.character = null;
      this._levelUps.clear();
      this._levelUpTimes.clear();
      this._doubtful.clear();
      this._othersBefore = new Set(this.strangers);
      this.otherPlayers.clear();
      return 'logged-out';
    }
    const area = readZone(message);
    if (area && area !== this._area.name) this._area = { name: area, count: this._area.count + 1 };
    const other = message.match(OTHER_PLAYER_RE)?.[1].toLowerCase();
    const levelUp = other ? null : readLevelUp(message);
    if (other) {
      this.otherPlayers.add(other);
      this.everAround.add(other);
      if (!this._levelUps.delete(other)) return '';
      if (other === this._lastKnown) this._lastKnown = '';
    } else if (levelUp && !this._isStillOther(levelUp.name.toLowerCase())) {
      this._levelUps.set(levelUp.name.toLowerCase(), levelUp);
      this._levelUpTimes.set(levelUp.name.toLowerCase(), time);
    } else {
      return '';
    }
    const before = this.character;
    this.character = this._pickPlayer();
    if (this.character === before) return '';
    return this.character ? 'named' : 'mistaken';
  }
}

module.exports = {
  CharacterTracker,
  PLAYER_CHAT_RE,
  isEnglishClient,
  isLoggedOut,
  readLevelUp,
  readLogMessage,
  readLogTime,
  readZone,
};

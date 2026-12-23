// What the lines of Path of Exile 2's Client.txt mean. Shared by the live watcher and the Verisium
// history scan, so both always agree on who is playing and where.

// Engine messages, with or without the timestamp. Only the INFO level counts: on every area change the
// game writes "[DEBUG Client ...] Got Instance Details from login server".
const INFO_LINE_RE = /^(?:\d{4}\/\d{2}\/\d{2}\s+\d{2}:\d{2}:\d{2}(?:\s+\d+(?:\s+[0-9a-f]+)?)?\s+)?\[INFO Client \d+\]\s*(.+)$/i;
// Global, trade, party, guild and whisper text. Players can type anything there, so it proves nothing.
const PLAYER_CHAT_RE = /^[#$%&@]/;

const LOADING_SCREEN_RE = /^\[LOADING SCREEN\]\s*\(([^)\r\n]+)\)\s*Duration/i;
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
  return String(line || '').trim().match(INFO_LINE_RE)?.[1].trim() || '';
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
  return SCENES_WITHOUT_ZONE.has(scene.toLowerCase()) ? '' : scene;
}

function isLoggedOut(message) {
  return LOGGED_OUT_RE.test(message) || LOGGED_OUT_SCENES.has(readScene(message).toLowerCase());
}

function readLevelUp(message) {
  const m = message.match(LEVEL_UP_RE);
  return m ? { name: m[1].trim(), className: m[2].trim(), level: Number(m[3]) } : null;
}

/**
 * Follows which character is being played. The log only names it when it levels up, so after every
 * return to character select it is unknown until the next level-up.
 *
 * Other players' level-ups look exactly the same. Nobody can change character without logging in again, so
 * of several names since one login only one is the player's: never one that joins or leaves the area, rather
 * one that `isOwn` (a saved build on this PC) or `lastKnown` (played before) knows, otherwise the first.
 */
class CharacterTracker {
  constructor({ lastKnown = '', isOwn = () => false } = {}) {
    this.character = null; // { name, className, level }
    this._lastKnown = String(lastKnown || '').toLowerCase();
    this._isOwn = isOwn;
    this.otherPlayers = new Set(); // lower-case names
    this._levelUps = new Map(); // the latest per lower-case name since the last login, without other players
    this.notPlayingBefore = []; // `notPlaying` when the login before this one ended
    this.playerBefore = ''; // and who was playing then
  }

  /** Lower-case names the log showed that are not the player's. */
  get notPlaying() {
    const names = new Set([...this.otherPlayers, ...this._levelUps.keys()]);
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

  /**
   * Returns 'logged-out', 'named' (also for every further level-up), 'mistaken' (it was another player and
   * nobody else is known) or, when nothing changed, ''.
   */
  read(message) {
    if (isLoggedOut(message)) {
      this.playerBefore = this.character?.name || '';
      if (this.character) this._lastKnown = this.character.name.toLowerCase();
      this.notPlayingBefore = this.notPlaying;
      this.character = null;
      this._levelUps.clear();
      return 'logged-out';
    }
    const other = message.match(OTHER_PLAYER_RE)?.[1].toLowerCase();
    const levelUp = other ? null : readLevelUp(message);
    if (other) {
      this.otherPlayers.add(other);
      if (!this._levelUps.delete(other)) return '';
      if (other === this._lastKnown) this._lastKnown = '';
    } else if (levelUp && !this.otherPlayers.has(levelUp.name.toLowerCase())) {
      this._levelUps.set(levelUp.name.toLowerCase(), levelUp);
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
  isLoggedOut,
  readLevelUp,
  readLogMessage,
  readLogTime,
  readZone,
};

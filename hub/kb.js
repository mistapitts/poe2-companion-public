const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'what', 'where', 'when',
  'which', 'who', 'why', 'how', 'does', 'did', 'can', 'could', 'should', 'would',
  'are', 'was', 'were', 'been', 'being', 'have', 'has', 'had', 'into', 'onto',
  'your', 'you', 'our', 'their', 'they', 'them', 'there', 'here', 'about', 'only',
  'just', 'also', 'work', 'works', 'get', 'gets', 'make', 'use', 'using', 'used',
  'poe', 'poe2', 'path', 'exile', 'game', 'any', 'all', 'not', 'but', 'out', 'much',
]);

const ACT_COUNT = 6;
const ACT_NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const ROMAN_NUMERAL_RE = /^(?=[ivx])(x{0,3})(ix|iv|v?i{0,3})$/;
const ACT_NUMBER_RE = new RegExp(`^(?:\\d+|[ivx]+|${ACT_NUMBER_WORDS.join('|')})(?![\\w%]|['\u2019](?!s\\b)|\\.\\d)`);
const ACT_RANGE_SEPARATOR_RE = /^\s*(?:[-\u2013\u2014]|(?:to|through|thru|until|till|up\s+to)\b)\s*(?:acts?\b\s*|acts?(?=\d))?/;
const ACT_LIST_SEPARATOR_RE = /^\s*(?:,\s*(?:(?:and|or|plus)\b|&)?|&|\+|\/|(?:and|or|plus)\b)\s*(?:acts?\b\s*|acts?(?=\d))?/;
// "act 1 2 3": the next act without a comma. In "act 1 2 passive points" the 2 counts the points.
const ACT_PLAIN_LIST_RE = /^\s+(\d)(?![\w%.])(?=\s+\d(?![\w%.])|(?!(?:\s+[a-z]+){0,3}\s+(?:points?|slots?|charges?|levels?)\b))/;
// "Which act I can ..." / "the act I'm in": here "I" is the player, not Act 1.
const PRONOUN_I_FOLLOWER_RE = /^\s+(?:can|cannot|could|should|would|will|shall|may|might|must|am|was|have|had|do|did|don|didn|haven|need|want|wanted|get|got|go|went|find|found|finished|completed|beat|killed|missed|started|reached|left|skipped|think|know|like|play|played|keep|kept|just|already|still|always|never|really|also|currently|only|ever|recently|and\s+my)\b/;

function readActNumber(raw) {
  if (/^\d/.test(raw)) return Number(raw);
  const word = ACT_NUMBER_WORDS.indexOf(raw);
  if (word >= 0) return word;
  const roman = raw.match(ROMAN_NUMERAL_RE);
  if (!roman) return 0;
  const units = { '': 0, i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9 };
  return roman[1].length * 10 + units[roman[2]];
}

/**
 * Reads every Act reference in a text: "Act 3", "Act3", "Act IV", "Acts IV, V and VI", "Acts 1-3", "Act 1 to Act 3".
 * `acts` holds the campaign Acts (1-6) it names, `unsupported` is true when it names any other Act (Act 0, Act XI,
 * Acts 5-8), and `remainder` is the text with the numbers taken out, so "III" is not mistaken for a topic word.
 */
function parseActRefs(text) {
  const str = String(text || '').toLowerCase();
  const acts = new Set();
  let unsupported = false;
  let remainder = '';
  let copied = 0;
  for (const m of str.matchAll(/\bacts?(?:\s*#\s*|\s+|-(?=\w)|(?=\d))/g)) {
    let pos = m.index + m[0].length;
    if (pos <= copied) continue;
    const start = pos;
    const readNumber = (at) => {
      const token = str.slice(at, at + 24).match(ACT_NUMBER_RE)?.[0];
      if (!token || (token === 'i' && PRONOUN_I_FOLLOWER_RE.test(str.slice(at + 1, at + 24)))) return null;
      return { value: readActNumber(token), end: at + token.length };
    };
    let current = readNumber(pos);
    if (!current) continue;
    const between = /\bbetween\s+$/.test(str.slice(Math.max(0, m.index - 12), m.index));
    const add = (n) => {
      if (n >= 1 && n <= ACT_COUNT) acts.add(String(n));
      else unsupported = true;
    };
    add(current.value);
    pos = current.end;
    for (;;) {
      const tail = str.slice(pos, pos + 40);
      const range = tail.match(ACT_RANGE_SEPARATOR_RE);
      const separator = range || tail.match(ACT_LIST_SEPARATOR_RE);
      const plain = separator ? null : tail.match(ACT_PLAIN_LIST_RE);
      const next = separator ? readNumber(pos + separator[0].length)
        : Number(plain?.[1]) === current.value + 1 ? { value: current.value + 1, end: pos + plain[0].length } : null;
      if (!next) break;
      if (range || (between && separator && /^\s*and\b/.test(separator[0]))) {
        const low = Math.min(current.value, next.value);
        const high = Math.max(current.value, next.value);
        for (let n = Math.max(1, low); n <= Math.min(ACT_COUNT, high); n += 1) acts.add(String(n));
      }
      add(next.value);
      current = next;
      pos = next.end;
    }
    remainder += `${str.slice(copied, start)} `;
    copied = pos;
  }
  return { acts, unsupported, remainder: remainder + str.slice(copied) };
}

function hasUnsupportedActReference(text) {
  return parseActRefs(text).unsupported;
}

function extractActNumbers(text) {
  return parseActRefs(text).acts;
}

function tokenize(text) {
  const { acts, remainder } = parseActRefs(text);
  const raw = remainder.match(/[a-z0-9]{3,}/g) || [];
  const tokens = new Set(raw.filter((tok) => !STOP_WORDS.has(tok)));
  for (const act of acts) {
    tokens.add(`act${act}`);
  }
  return tokens;
}

// Words that ask for something without saying what. A note that answers the question need not repeat them.
const QUESTION_WORDS = new Set(`act permanent permanently campaign buff bonus reward quest boss side optional option choice list location located locate place spot zone area
  find give giving given grant obtain earn receive acquire collect claim offer kill fight beat defeat face drop hand turn talk speak visit go going
  need want tell show know see look looking available exactly please many every each both complete full there one ones thing player character
  come from happen possible able help quick guide info information name called`.split(/\s+/));
const SHORT_FACT_WORDS = new Set(['es', 'hp', 'xp', 'ci']);
const WORD_ALIASES = { max: 'maximum', res: 'resistance' };

const readWord = (raw) => {
  const word = raw.length > 3 ? raw.replace(/(?<=(?:ss|us|x|ch|sh))es$|(?<=[^su])s$/, '') : raw;
  return WORD_ALIASES[word] || word;
};

/**
 * What a question asks for, as groups of words that stand together: "maximum cold resistance and spirit" gives
 * [maximum, cold, resistance] and [spirit].
 */
function readAskedFacts(question) {
  const facts = [[]];
  for (const raw of parseActRefs(question).remainder.match(/[a-z0-9]+(?:\.\d+)*|[^\sa-z0-9]/g) || []) {
    const word = readWord(raw);
    if (QUESTION_WORDS.has(word)) continue;
    const isFact = /^\d/.test(raw) || SHORT_FACT_WORDS.has(raw) || (raw.length > 2 && !STOP_WORDS.has(raw));
    if (isFact) facts[facts.length - 1].push(word);
    else if (raw !== '+' && raw !== '%') facts.push([]);
  }
  return facts.filter((fact) => fact.length);
}

/**
 * Which of the asked facts the notes do not hold. The words of one fact must stand in one line: "Fire" in one bullet
 * and "Resistance" in another say nothing about Fire Resistance.
 */
function findMissingFacts(facts, notes) {
  const lines = notes.flatMap((note) => [note.heading, (note.tags || []).join(', '), ...note.body.split('\n')])
    .map((line) => (line.toLowerCase().match(/[a-z0-9]+(?:\.\d+)*/g) || []).map(readWord));
  return facts.filter((fact) => !lines.some((line) => fact.every((word) => line.some((other) => other === word || (word.length > 4 && other.startsWith(word))))));
}

/** The short version that a saved answer starts with, or the lines that hold what is asked. A question for a whole list gets the headings. */
function summarizeNote(note, question, notes = [note]) {
  const linesOf = ({ body }) => body.split('\n').map((line) => line.trim()).filter((line) => line && !NOTE_META_RE.test(line));
  const isBullet = (line) => /^[-*\u2022]\s/.test(line);
  const lines = linesOf(note);
  const plain = (line) => line.replace(/^(?:[-*\u2022]\s+|#+\s*|>\s*)/, '').replace(/\*\*/g, '').trim();
  const shortVersion = lines.map(plain).map((line) => line.match(/^TL;?DR\b[:\s]*(.+)/i)?.[1]).find(Boolean);
  if (shortVersion) return shortVersion;
  const bullets = lines.filter(isBullet);
  if (!bullets.length) return plain(lines[0] || note.heading).slice(0, 170);

  const facts = readAskedFacts(question);
  if (!facts.length) return notes.map(({ heading }) => heading).join(' | ');
  const missingIn = (wanted, line) => findMissingFacts(wanted, [{ heading: '', body: line }]).length;
  // "How many ... in the campaign" asks for the total, not for the places that give two each.
  const total = /\b(?:how\s+(?:many|much)|total)\b/i.test(question) && !extractActNumbers(question).size
    && notes.flatMap(linesOf).find((line) => isBullet(line) && /\btotal\b/i.test(line) && !missingIn(facts, line));
  if (total) return plain(total);
  // "Does not grant +2 passive points" names the reward, but this is not where it comes from.
  const words = facts.flat().map((word) => [word]);
  const denies = (line) => (line.replace(/\*\*/g, '').match(/\b(?:not|no|never)\b[^.;,()\u2014]*/gi) || []).some((part) => missingIn(words, part) * 2 <= words.length);
  const affirmed = bullets.filter((line) => !missingIn(facts, line) && !denies(line));
  if (affirmed.length) return affirmed.slice(0, 3).map(plain).join(' | ');
  const qTokens = tokenize(question);
  const matches = (line) => [...tokenize(line)].filter((token) => qTokens.has(token)).length;
  return plain(bullets.reduce((best, line) => (matches(line) > matches(best) ? line : best)));
}

/** In a note about several Acts a fact belongs to the asked Act only when its line, or the subheading above it, says so. */
function holdsFactsForAct(facts, note, act) {
  if (!facts.length || extractActNumbers(`${note.heading} ${(note.tags || []).join(' ')}`).size < 2) return true;
  let acts = new Set();
  const lines = [];
  for (const line of note.body.split('\n').filter((text) => !NOTE_META_RE.test(text.trim()))) {
    const named = extractActNumbers(line);
    if (/^\s*#/.test(line)) acts = named;
    if ((named.size ? named : acts).has(act)) lines.push(line);
  }
  return !findMissingFacts(facts, [{ heading: '', body: lines.join('\n') }]).length;
}

// Words that turn a question into its opposite, one side against the other.
const OPPOSITE_SIDES = [
  [/\b(?:increas|rais|improv)\w*|\b(?:higher|faster)\b/, /\b(?:decreas|reduc|lower)\w*|\bslower\b/],
  [/\b(?:add|equip|gain)(?:s|ing)?\b/, /\b(?:remov|unequip|los(?:e|ing))\w*/],
  [/\b(?:good|best|strong|strongest)\b/, /\b(?:bad|worst|weak|weakest)\b/],
  [/\b(?:start|open|join)(?:s|ing)?\b/, /\b(?:stop|close|leave|quit)(?:s|ping|ting|ing)?\b/],
  [/\b(?:buy|buying)\b/, /\b(?:sell|selling)\b/],
  [/\bmin(?:imum)?\b/, /\bmax(?:imum)?\b/],
  [/\bmelee\b/, /\branged\b/],
  [/\bget(?:ting)? in(?:to|side)?\b/, /\bget(?:ting)? out\b/],
];
// "turn off item labels on controller": the first of the two words belongs to the switch.
const SWITCH_RE = /\b(?:turn|switch|toggle|set)\w*(?:\s+[\w'-]+){0,5}?\s+(on|off)\b|\b(enabl|activat|show(?!\w*\s+(?:me|us)\b))|\b(?:disabl|deactivat|hide|hiding)/;

function switchSide(text) {
  const match = text.match(SWITCH_RE);
  return !match ? 0 : match[1] === 'on' || match[2] ? 1 : -1;
}

const SIDE_WORDS = "((?:[\\w'+%-]+ ){0,2}[\\w'+%-]+)";
// Statements with a direction, each read as [first, second]: from -> to, chosen -> given up, earlier -> later.
const DIRECTION_RES = [
  [new RegExp(`\\bfrom ${SIDE_WORDS} (?:in)?to ${SIDE_WORDS}`), 'move'],
  [new RegExp(`\\b(?:in)?to ${SIDE_WORDS} from ${SIDE_WORDS}`), 'move', true],
  [new RegExp(`\\b${SIDE_WORDS} (?:in)?to ${SIDE_WORDS}`), 'move'],
  [new RegExp(`\\b${SIDE_WORDS} (?:instead of|rather than|over|than) ${SIDE_WORDS}`), 'choice'],
  [new RegExp(`\\b${SIDE_WORDS} before ${SIDE_WORDS}`), 'order'],
  [new RegExp(`\\b${SIDE_WORDS} after ${SIDE_WORDS}`), 'order', true],
];
const sideWords = (text) => new Set((text.match(/[a-z0-9]+/g) || []).map(readWord).filter((word) => word.length > 1 && !STOP_WORDS.has(word) && !QUESTION_WORDS.has(word)));
const sharesWord = (a, b) => [...a].some((word) => b.has(word));

function readDirections(text) {
  return DIRECTION_RES.flatMap(([re, kind, isReversed]) => {
    const match = text.match(re);
    if (!match) return [];
    const sides = [sideWords(match[1]), sideWords(match[2])];
    return [{ kind, sides: isReversed ? sides.reverse() : sides }];
  });
}

const readExclusions = (text) => new Set([...text.matchAll(/\b(?:without|no)\s+(?:(?:any|an?|the|my|using|having|use of)\s+)*([a-z0-9]+)/g)].map((match) => readWord(match[1])));

/**
 * True when a note says the opposite of what is asked although it holds the same words: "without minions" for "with
 * minions", "from Spark to Comet" for "from Comet to Spark", "turn off" for "turn on".
 */
function answersOppositeQuestion(question, note) {
  const plain = (text) => text.toLowerCase().replace(/[*_`\u2018\u2019]/g, (ch) => (/[*_`]/.test(ch) ? '' : "'")).replace(/\s*(?:->|\u2192)\s*/g, ' to ').replace(/[ \t]+/g, ' ');
  const asked = plain(question.slice(0, 1000));
  const heading = plain(note.heading);
  const body = plain(note.body);
  const excluded = readExclusions(asked);
  const excludedByHeading = readExclusions(heading);
  const excludedByNote = new Set([...excludedByHeading, ...readExclusions(body)]);
  if ([...excluded].some((word) => !excludedByNote.has(word)) || [...excludedByHeading].some((word) => !excluded.has(word))) return true;

  // Next to its answer a note mentions many things. Only the switch words are clear enough to look for them there.
  const wanted = switchSide(asked);
  if (wanted && (switchSide(heading) || switchSide(body)) === -wanted) return true;
  for (const [one, other] of OPPOSITE_SIDES) {
    const sideOf = (text) => Number(one.test(text)) - Number(other.test(text));
    if (sideOf(asked) && sideOf(heading) === -sideOf(asked)) return true;
  }

  const noted = [...readDirections(heading), ...body.split('\n').flatMap((line) => readDirections(line.slice(0, 400)))];
  return readDirections(asked).some(({ kind, sides: [first, second] }) => {
    const related = noted.filter((other) => other.kind === kind);
    const isReversed = ({ sides }) => sharesWord(first, sides[1]) && sharesWord(second, sides[0]);
    return related.some(isReversed) &&
      !related.some((other) => !isReversed(other) && sharesWord(first, other.sides[0]) && sharesWord(second, other.sides[1]));
  });
}

// "Have I finished Act 3?", "which rewards am I missing" ask about this player's progress, which a static note cannot know.
const PERSONAL_PROGRESS_RE = new RegExp([
  "\\b(?:have|has|had|did|am|was|were|haven['\u2019]?t|hasn['\u2019]?t|didn['\u2019]?t)\\s+(?:i|we|my)\\b",
  "\\b(?:i|we)\\s+(?:(?:have|had)\\s+)?(?:(?:already|still|just|not|never|haven['\u2019]?t|have\\s+not|didn['\u2019]?t|did\\s+not)\\s+)+(?:have|need|got|get|done|do|did|finish\\w*|complet\\w*|miss\\w*|collect\\w*|claim\\w*|kill\\w*|beat\\w*|taken|took)\\b",
  "\\b(?:i|we)(?:\\s+have|['\u2019]ve)\\s+(?:got|done|finished|completed|missed|collected|claimed|killed|beaten|taken|left|skipped)\\b",
  "\\b(?:i|we)\\s+(?:missed|finished|completed|skipped|forgot|collected|claimed|killed|beat|did)\\b",
  "\\bi(?:['\u2019]m|\\s+am)\\s+(?:missing|done|finished)\\b",
  "\\b(?:do|can|should|could|must)\\s+(?:i|we)\\s+(?:still|already|have\\b(?!\\s+to\\b))",
  "\\b(?:left|remaining|missing)\\s+(?:for|on)\\s+(?:me|my)\\b",
  "\\bmy\\s+(?:\\w+\\s+){0,4}(?:progress|completion|checklist|list|tracker|log|journal)\\b",
  "\\b(?:is|are)\\s+(?:still\\s+)?(?:missing|left|remaining|outstanding|incomplete|unfinished|undone|unclaimed|uncollected)\\b",
  "\\b(?:missing|remaining|outstanding|incomplete|unfinished|undone|unclaimed|uncollected)\\b.{0,120}\\b(?:my|me|i)\\b",
  "\\b(?:my|me|i)\\b.{0,120}\\b(?:missing|remaining|outstanding|incomplete|unfinished|undone|unclaimed|uncollected)\\b",
  "\\b(?:have|has)\\s+been\\s+(?:done|finished|completed|collected|claimed|taken|missed)\\b",
  "^\\s*(?:is|are)\\b.*\\b(?:done|finished|complete|completed|collected|claimed|missing)\\s*\\??\\s*$",
].join('|'), 'i');

function atomicWriteText(filePath, content) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, filePath);
}

const PERSONAL_FILE = 'personal_notes.md';
const NOTE_META_RE = /^(?:-\s*)?(?:\*\*)?(?:Zone|Tags|Sources|QuestionId|Revision|Character|Saved):/i;

/** The text of the personal notes, '' when there are none yet. Throws when the file cannot be read right now. */
function readPersonalNotes(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return '';
    throw err;
  }
}

/** A note about the endgame says nothing about an Act of the campaign. */
const isEndgameNote = (note) => /\bendgame\b/i.test(`${note.heading} ${(note.tags || []).join(' ')}`) && !extractActNumbers(`${note.heading} ${(note.tags || []).join(' ')}`).size;

const isSameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

const BUILD_ANSWER_ZONES = new Set(['build coach', 'build advisor', 'upgrade shopper', 'quick goal help']);

/** Whether a note may answer this character. Agent answers about a build that name no character are from older versions: nobody knows whose they are. */
function isNoteFor(note, characterName) {
  if (note.characterName) return isSameName(note.characterName, characterName);
  return !((note.tags || []).includes('agent-answer') && BUILD_ANSWER_ZONES.has(String(note.zone || '').toLowerCase()));
}

/** Two saved answers with one heading: the later one corrects the earlier one, so only the later one counts as advice. */
function withoutCorrectedNotes(hits, sections) {
  const isCorrected = (note) => note.sourceFile === PERSONAL_FILE && sections.some((other, position) => position > note.position &&
    other.sourceFile === PERSONAL_FILE && other.heading.toLowerCase() === note.heading.toLowerCase() &&
    isSameName(other.characterName, note.characterName));
  return hits.filter((note) => !isCorrected(note));
}

const stripSourceLines = text => String(text || '').replace(/^[ \t]*(?:[-*]\s+)?(?:\*\*)?Sources:(?:\*\*)?[^\r\n]*(?:\r?\n|$)/gim, '').trim();

class KnowledgeBase {
  constructor(kbDir, personalNotesPath = null) {
    this.kbDir = path.resolve(kbDir);
    this.personalNotesPath = personalNotesPath
      ? path.resolve(personalNotesPath)
      : path.join(this.kbDir, 'personal_notes.md');
    this.sections = [];
    this.patchTag = 'poe2-launch';
    this.reload();
  }

  reload() {
    const personalNotes = this.sections.filter((section) => section.sourceFile === PERSONAL_FILE);
    this.sections = [];
    const manifestPath = path.join(this.kbDir, 'manifest.json');
    if (fs.existsSync(manifestPath)) {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      this.patchTag = manifest.patch_tag || 'poe2-launch';
      const allowedFiles = Array.isArray(manifest.files) ? manifest.files : [];

      for (const relName of allowedFiles) {
        if (typeof relName !== 'string') continue;
        const candidate = path.resolve(this.kbDir, relName);
        if (!candidate.startsWith(this.kbDir + path.sep)) continue;
        if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) continue;
        const text = fs.readFileSync(candidate, 'utf8');
        this._parseMarkdown(path.basename(candidate), text);
      }
    }

    this.sections.push(...personalNotes);
    this.personalNotesUnread = true;
    this._readPersonalNotesIfNeeded();
  }

  /** The app works without the personal notes while another program holds the file, and reads them as soon as it can. */
  _readPersonalNotesIfNeeded() {
    if (!this.personalNotesUnread) return;
    try {
      this._setPersonalNotes(readPersonalNotes(this.personalNotesPath));
    } catch { /* still held */ }
  }

  _setPersonalNotes(text) {
    this.sections = this.sections.filter((section) => section.sourceFile !== PERSONAL_FILE);
    this._parseMarkdown(PERSONAL_FILE, text);
    this.personalNotesUnread = false;
  }

  _parseMarkdown(filename, text) {
    let currentHeading = null;
    let buffer = [];

    const flush = () => {
      if (!currentHeading) return;
      const body = buffer.join('\n').trim();
      if (!body) return;
      const zoneMatch = body.match(/(?:^|\n)\s*(?:-\s*)?(?:\*\*Zone:\*\*|Zone:)\s*([^\n]+)/i);
      const tagsMatch = body.match(/(?:^|\n)\s*(?:-\s*)?(?:\*\*Tags:\*\*|Tags:)\s*([^\n]+)/i);
      const qidMatch = body.match(/(?:^|\n)\s*(?:-\s*)?(?:\*\*QuestionId:\*\*|QuestionId:)\s*([^\n]+)/i);
      // Only from the lines that publishEntry writes above a note: an answer may contain such a line as well.
      const characterMatch = body.split(/\n\s*\n/)[0].match(/^- \*\*Character:\*\* (.+)$/m);
      const sourceQuestionId = qidMatch ? qidMatch[1].trim() : null;
      const baseIdSeed = sourceQuestionId
        ? `${filename}::qid::${sourceQuestionId}`
        : `${filename}::${currentHeading}::${this.sections.filter((s) => s.sourceFile === filename && s.heading.toLowerCase() === currentHeading.toLowerCase()).length}`;
      const id = sha256(baseIdSeed).slice(0, 12);
      const entry = {
        id,
        sourceFile: filename,
        heading: currentHeading,
        body,
        zone: zoneMatch ? zoneMatch[1].trim() : null,
        tags: tagsMatch ? tagsMatch[1].split(',').map((t) => t.trim()).filter(Boolean) : [],
        ...(sourceQuestionId ? { sourceQuestionId } : {}),
        ...(characterMatch ? { characterName: characterMatch[1].trim() } : {}),
        digest: sha256(body).slice(0, 16),
      };
      // Only supersede an earlier section when both share the EXACT same QuestionId!
      // Never delete or collapse unrelated handwritten notes or distinct Q&As just because they share a heading.
      const dupIdx = sourceQuestionId
        ? this.sections.findIndex((s) => s.sourceFile === filename && s.sourceQuestionId === sourceQuestionId)
        : -1;
      if (dupIdx >= 0) {
        this.sections[dupIdx] = entry;
      } else {
        this.sections.push(entry);
      }
    };

    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith('## ')) {
        flush();
        currentHeading = line.replace(/^##\s+/, '').trim();
        buffer = [];
      } else if (line.startsWith('# ')) {
        continue;
      } else if (currentHeading) {
        buffer.push(line);
      }
    }
    flush();
  }

  listAll() {
    this._readPersonalNotesIfNeeded();
    return this.sections.map((s) => ({ ...s, body: stripSourceLines(s.body) }));
  }

  findByZone(zoneName) {
    if (!zoneName) return [];
    const target = String(zoneName).trim().toLowerCase();
    if (!target) return [];
    this._readPersonalNotesIfNeeded();
    const words = (s) => ' ' + String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/^the /, '') + ' ';
    const zone = words(target);
    if (!zone.trim()) return [];
    const matches = this.sections.filter((sec) => sec.zone
      ? sec.zone.split(/[,;]/).some((part) => words(part) === zone)
      : words(sec.heading).includes(zone));
    const rank = (sec) => sec.sourceFile !== PERSONAL_FILE ? 2 : sec.sourceQuestionId ? 1 : 0;
    return matches.reverse().sort((a, b) => rank(a) - rank(b)).map(s => ({ ...s, body: stripSourceLines(s.body) }));
  }

  // The browser searches literal parts of words. The coach uses separate relevance and coverage limits.
  browse(query, zone = null) {
    const terms = String(query).trim().toLowerCase().split(/\s+/).filter(Boolean);
    const sections = zone ? this.findByZone(zone) : this.listAll();
    return sections.filter((sec) => {
      const text = [sec.heading, sec.zone, ...(sec.tags || []), sec.body].join(' ').toLowerCase();
      return terms.every((term) => text.includes(term));
    });
  }

  /** With `characterName` (also an empty one), notes about other characters are left out. */
  search(query, { maxSections = 4, zone = null, characterName, strictActScope = false } = {}) {
    this._readPersonalNotesIfNeeded();
    const question = String(query || '').replace(/\b(to|(?:should|can|could|do|would) (?:i|we|you))\s+focus\b/gi, '$1')
      .replace(/(?<!\b(?:a|the|my|your) )\bfocus\s+on\b/gi, '');
    const qTokens = tokenize(question);
    const scopes = [['amulet', 'wand', 'staff', 'focus'], ['poison', 'bleed', 'ignite', 'chill', 'shock', 'withered']];
    if (qTokens.size === 0 && !zone) {
      return this.sections.slice(0, maxSections);
    }

    const queryActs = extractActNumbers(query);
    const unsupportedActQuery = hasUnsupportedActReference(query);
    const zoneLower = zone ? String(zone).trim().toLowerCase() : '';
    const scored = [];

    for (let idx = 0; idx < this.sections.length; idx++) {
      const sec = this.sections[idx];
      if (characterName !== undefined && !isNoteFor(sec, characterName)) continue;
      const headingLower = sec.heading.toLowerCase();
      const scope = `${sec.heading} ${(sec.tags || []).join(' ')}`;
      const secActs = extractActNumbers(scope);
      const labels = tokenize(scope);
      if (sec.sourceFile !== PERSONAL_FILE && scopes.some(group => {
        const asked = group.filter(term => qTokens.has(term) || qTokens.has(term + 's'));
        const scoped = group.filter(term => labels.has(term) || labels.has(term + 's'));
        return asked.length && scoped.length && !asked.some(term => scoped.includes(term));
      })) continue;
      let sharesAct = false;
      if (unsupportedActQuery && queryActs.size === 0 && secActs.size > 0) {
        continue;
      }
      if (queryActs.size > 0 && secActs.size > 0) {
        sharesAct = strictActScope ? [...secActs].every((a) => queryActs.has(a)) : [...queryActs].some((a) => secActs.has(a));
        if (!sharesAct) continue;
      }
      const secTokens = tokenize(`${sec.heading} ${sec.body} ${(sec.tags || []).join(' ')}`);

      let overlap = 0;
      let topicalHits = 0;
      for (const tok of qTokens) {
        if (tok === 'act' || tok === 'acts' || /^[1-6]$/.test(tok) || /^act[1-6]$/.test(tok)) continue;
        let hitThisToken = false;
        if (secTokens.has(tok)) {
          overlap += 1;
          hitThisToken = true;
        }
        if (headingLower.includes(tok)) {
          overlap += 2;
          hitThisToken = true;
        }
        if (hitThisToken) topicalHits += 1;
      }
      // Require substantive non-Act topical relevance before applying Act/Zone boosts,
      // and keep topicalScore separate so Act/Zone boosts never auto-answer unrelated questions!
      const actBoost = sharesAct && topicalHits >= 1 ? 2 : 0;

      let zoneBoost = 0;
      if (zoneLower) {
        const secZone = (sec.zone || '').toLowerCase();
        if ((secZone && (secZone.includes(zoneLower) || zoneLower.includes(secZone))) || headingLower.includes(zoneLower)) {
          zoneBoost = 3;
        }
      }

      const score = overlap + zoneBoost + actBoost;
      if (score > 0) scored.push({ score, topicalScore: overlap, topicalHits, idx, sec });
    }

    // Of equally good personal notes the latest comes first.
    const isPersonal = (item) => item.sec.sourceFile === PERSONAL_FILE;
    scored.sort((a, b) => b.score - a.score || b.topicalScore - a.topicalScore || (isPersonal(a) && isPersonal(b) ? b.idx - a.idx : a.idx - b.idx));
    return scored.slice(0, maxSections).map((item) => ({ ...item.sec, position: item.idx, score: item.score, topicalScore: item.topicalScore, topicalHits: item.topicalHits }));
  }

  /** `inOneOfItsActs` accepts a note about several Acts whose lines do not say which Act they are about. */
  selectAutoAnswerHits(query, { zone = null, characterName = '', maxSections = 2, inOneOfItsActs = false } = {}) {
    const effectiveQuery = String(query || '').trim()
      .replace(/\bpermanent\s+\+?10%\s+fire resistance\b/i, 'permanent fire resistance')
      .replace(/\b\+?10%\s+permanent fire resistance\b/i, 'permanent fire resistance');
    if (!effectiveQuery) return [];
    const isFindRelic = /\b(?:find|get|drop|drops|obtain|farm|pick\s*up|loot|locate)\b/i.test(effectiveQuery);
    const isPlaceRelic = /\b(?:place|put|hand\s+in|turn\s+in|use|deliver|bring|insert|socket|altar|medallion)\b/i.test(effectiveQuery);
    const isHowPlaceRelic = /^how\b/i.test(effectiveQuery) &&
      !/^how\s+much\b/i.test(effectiveQuery) &&
      !/\b(?:if\s+i\s+use|rewards?)\b/i.test(effectiveQuery) &&
      /\b(?:place|put|hand\s+in|turn\s+in|deliver|bring|insert|socket|use)\b/i.test(effectiveQuery);
    const isHowFindRelic = /^how\b/i.test(effectiveQuery) &&
      !/^how\s+much\b/i.test(effectiveQuery) &&
      !/\b(?:rewards?)\b/i.test(effectiveQuery) &&
      /\b(?:find|get|obtain|farm|pick\s*up|loot|locate)\b(?:\s+(?:both|either|each|all|the|a|an|my|your|act\s+2|two|2|sun|kabala|and|or|&|,)){0,8}\s+(?:sun|kabala|clan\s+relics?)\b/i.test(effectiveQuery);
    const mentionsRelicTarget =
      /\b(?:sun|kabala)(?:\s+(?:and|or|&)\s+(?:sun|kabala))?\s+clan\s+relics?\b/i.test(effectiveQuery) ||
      (/\bclan\s+relics\b/i.test(effectiveQuery) && (/^where\b/i.test(effectiveQuery) || /\bancient\s+vows?\b/i.test(effectiveQuery) || isFindRelic || isPlaceRelic)) ||
      (/\b(?:both|two|2)\s+clan\s+relics?\b/i.test(effectiveQuery) && (/^where\b/i.test(effectiveQuery) || /\bancient\s+vows?\b/i.test(effectiveQuery) || isFindRelic || isPlaceRelic)) ||
      (/\bclan\s+relics?\b/i.test(effectiveQuery) && /\bancient\s+vows?\b/i.test(effectiveQuery) && (isFindRelic || isPlaceRelic));
    const isBothRelicsQuery = /\b(?:both|two|2)\s+clan\s+relics?\b/i.test(effectiveQuery) ||
      /\bclan\s+relics\b/i.test(effectiveQuery) ||
      (/\bclan\s+relics?\b/i.test(effectiveQuery) && /\bancient\s+vows?\b/i.test(effectiveQuery));
    if ((/^where\b/i.test(effectiveQuery) || isHowPlaceRelic || isHowFindRelic) &&
        mentionsRelicTarget &&
        !/\b(?:not|except|instead|beat|kill|fight|defeat|survive|delete|sell|trade|price|cost|worth)\b/i.test(effectiveQuery)) {
      const actRefs = parseActRefs(effectiveQuery);
      if (!actRefs.unsupported && (!actRefs.acts.size || (actRefs.acts.size === 1 && actRefs.acts.has('2')))) {
        const rewards = this.sections.find(section => section.sourceFile === 'poe2_mechanics.md' &&
          section.heading === 'Clan Relic options in Ancient Vows');
        const location = this.sections.find(section => section.sourceFile === 'poe2_campaign_progression.md' &&
          /\bKeth for the Kabala Clan Relic and in the Bone Pits for the Sun Clan Relic\b/i.test(section.body));
        const progression = this.sections.find(section => section.sourceFile === 'poe2_campaign_progression.md' &&
          /\bMedallion Altar near the Valley of the Titans waypoint\b/i.test(section.body));
        if (isFindRelic && (isPlaceRelic || isBothRelicsQuery) && location && rewards) {
          return [{
            ...rewards,
            body: `- Drop locations: **Keth** for the **Kabala Clan Relic**, **Bone Pits** for the **Sun Clan Relic** (Act 2).\n- Put the **Kabala Clan Relic** and **Sun Clan Relic** in the **Medallion Altar near the Valley of the Titans waypoint** (Act 2).\n${rewards.body}`,
          }];
        }
        if (isPlaceRelic) {
          if (rewards && progression) {
            return [{
              ...rewards,
              body: `- Put the **Kabala Clan Relic** and **Sun Clan Relic** in the **Medallion Altar near the Valley of the Titans waypoint** (Act 2).\n${rewards.body}`,
            }];
          }
          if (rewards) return [rewards];
        } else if (location) {
          return [location];
        }
      }
    }
    // Static personal KB notes must only auto-answer affirmative factual lookups (locations, quest rewards,
    // permanent buff lists, mechanics summaries) and NEVER hijack survival/readiness checks, recommended level
    // questions, personal build-choice questions, or live market/gear advice!
    if (hasUnsupportedActReference(effectiveQuery)) {
      return [];
    }
    const isPersonalBuildOrReadinessQuestion =
      PERSONAL_PROGRESS_RE.test(effectiveQuery) ||
      /\b(?:(?<!\bwhere\s+)(?:can|will|would|could)\s+i\s+(?:survive|beat|kill|tank|do|clear|handle|run|enter|start|fight|face)|am\s+i\s+(?:ready|tanky|strong|safe|underleveled|overleveled|good\s+enough|strong\s+enough|prepared)|(?:is|are)\s+(?:my\s+)?(?:character|build|level|fire|cold|lightning|chaos|ele(?:mental)?|all)?\s*(?:res(?:ist(?:ance)?s?)?|life|es|energy\s+shield|armour|armor|evasion|dps|damage|defen[cs]es?|gear|stats?)\s+(?:good|high|high\s+enough|enough|ready|capped|safe|fine|ok|okay|sufficient|adequate|too\s+low|low)|whether\s+(?:my\s+)?(?:fire|cold|lightning|chaos|ele(?:mental)?|all)?\s*(?:res(?:ist(?:ance)?s?)?|life|es|energy\s+shield|armour|armor|evasion|dps|damage|level)\s+(?:is|are)\s+(?:sufficient|adequate|enough|good|high\s+enough|ready|capped|safe)|(?:sufficient|adequate|enough|ready|safe|prepared)\s+(?:for|against|to\s+(?:beat|fight|face|kill|clear|survive|tank|handle|start|enter))\s+[a-z0-9'’-]+|is\s+\d+%?\s+(?:(?:fire|cold|lightning|chaos|ele(?:mental)?|all)\s+)?(?:res(?:ist(?:ance)?)?|life|es|energy\s+shield|armour|armor|evasion|dps)\s+(?:safe|enough|good|fine|ok|okay|high\s+enough|sufficient|adequate|ready)|what\s+(?:level|(?:\w+\s+){0,2}(?:res(?:ist(?:ance)?)?|life|es|energy\s+shield|armour|armor|evasion|stats?|defen[cs]es?))\s+(?:should\s+i\s+(?:be|have|get|aim|target|bring)|is\s+(?:recommended|suggested|needed|safe|enough|required|ideal|good)|do\s+i\s+need)|(?:recommended|suggested|target|minimum|safe)\s+(?:level|(?:\w+\s+){0,2}(?:res(?:ist(?:ance)?)?|life|es|energy\s+shield|armour|armor|evasion|stats?|defen[cs]es?))\s+(?:for|to\s+(?:beat|fight|kill|clear|survive|tank|handle)|before)|should\s+i\s+(?:choose|pick|take|equip|use|wear|buy|craft|run|have|get|aim|stack|bring|go\s+for|fight|face|try|farm|level)|which\s+(?:one\s+)?should\s+i\s+(?:choose|pick|take)|with\s+\d+%?\s+(?:fire|cold|lightning|chaos|ele(?:mental)?)\s+res\w*|do\s+i\s+(?:have\s+enough|need\s+more)\s+(?:life|es|energy\s+shield|fire|cold|lightning|chaos|ele(?:mental)?|res|resist\w*|dps|damage|levels?)|enough\s+(?:life|es|energy\s+shield|fire|cold|lightning|chaos|ele(?:mental)?|res|resist\w*|dps|damage)|(?:ready|safe|prepared)\s+for\s+(?:acts?\s*(?:\d|[ivx]+\b)|the\s+(?:act|boss|maps?|endgame|trial))|better\s+for\s+my\s+build|on\s+my\s+(?:build|character)|my\s+(?:current\s+)?(?:character|build|level\s+\d+))\b/i.test(effectiveQuery) ||
      /\bwhich\s+[^?]{0,45}\s+should\s+i\s+(?:choose|pick|take|use)\b/i.test(effectiveQuery) ||
      (/\b\d+\s*%/.test(effectiveQuery) && /\b(?:safe|enough|sufficient|adequate|survive|ready|ok|okay|fine|tank)\b/i.test(effectiveQuery) && /\b(?:res|resist(?:ance)?|fire|cold|lightning|chaos|life|es|energy\s+shield|armour|armor|evasion)\b/i.test(effectiveQuery));
    if (isPersonalBuildOrReadinessQuestion) {
      return [];
    }
    // The notes list what is where. They do not say what is absent, or how a fight is won.
    if (/\b(?:not|except|excluding|besides|other\s+than)\b|n['\u2019]t\b|\bhow\s+(?:do|can|could|to|would)\b[^?]{0,120}\b(?:beat|kill|fight|defeat|survive|counter|dodge|avoid|cheese|solo)\b/i.test(effectiveQuery)) {
      return [];
    }
    // The notes only say which quest choices can be changed later, not how to take back passive points.
    if (/\b(?:respec|refund|reset|unallocate|reallocate)\w*\b/i.test(effectiveQuery) && /\b(?:passives?|points?|tree|nodes?|ascendanc(?:y|ies)|skills?|character)\b/i.test(effectiveQuery)) {
      return [];
    }
    const isExplicitStaticRewardQuantity =
      /\bhow\s+much\s+(?:permanent\s+)?(?:spirit|cold|fire|lightning|chaos|elemental|resist(?:ance)?|life|mana|passive|skill\s+points?|charm|stun|ailment)\b/i.test(effectiveQuery) &&
      /\b(?:do\s+i\s+get|does\s+[^?]{1,50}\s+(?:give|grant|reward)|gives?|grants?|rewards?|from\s+(?:the\s+)?[a-z]+)\b/i.test(effectiveQuery) &&
      !/\b(?:should\s+i\s+(?:have|get|aim|stack|bring)|before\s+(?:fighting|facing|entering)?|enough|need\s+(?:for|before|to\s+beat)|for\s+(?:the\s+)?act\s*\d|for\s+(?:the\s+)?(?:final\s+)?boss)\b/i.test(effectiveQuery);
    const isLiveMarketOrGearAdvice =
      /\b(?:prices?|pricing|costs?|worth|value|divine\s+orb|exalted\s+orb|chaos\s+orb|mirror\s+of|trade|buy|sell|market|economy|poe\.ninja)\b/i.test(effectiveQuery) ||
      /\bhow\s+much\s+(?:for|is|are)\b/i.test(effectiveQuery) ||
      /\b(?:best|which|what)\s+(?:of\s+(?:these|those|the|my)\s+)?(?:rare|magic|unique|normal|crafted|base|skill|support|spirit|meta)?\s*(?:weapon|gear|item|ring|belt|boots|gloves|helmet|armour|armor|amulet|wand|bow|spear|staff|quarterstaff|crossbow|mace|sword|axe|sceptre|shield|focus|flask|support\s+gems?|skill\s+gems?|spirit\s+gems?|gems?|build)s?\b/i.test(effectiveQuery) ||
      /\b(?:to\s+equip|equip\s+in\s+the)\b/i.test(effectiveQuery) ||
      (/\bhow\s+much\b/i.test(effectiveQuery) && !isExplicitStaticRewardQuantity);
    if (isLiveMarketOrGearAdvice) {
      return [];
    }
    if (/^(?:what (?:is|was) (?:the )?)?(?:(?:base|default|normal) duration of bleeding|(?:base|default|normal) bleeding duration|bleeding's (?:base|default|normal) duration)[?.!]*$/i.test(effectiveQuery)) {
      const base = this.sections.find(note => note.sourceFile === 'poe2_mechanics.md' && note.heading === 'Bleeding duration and damage');
      if (base) return [base];
    }
    const qTokens = tokenize(effectiveQuery);
    const nonActTokens = [...qTokens].filter((tok) => tok !== 'act' && tok !== 'acts' && !/^[1-6]$/.test(tok) && !/^act[1-6]$/.test(tok));
    if (nonActTokens.length < 2) return [];
    const queryActs = extractActNumbers(effectiveQuery);
    const facts = readAskedFacts(effectiveQuery);
    const holdsAnswer = (notes) => !findMissingFacts(facts, notes).length;
    const zoneTokens = tokenize(zone || '');
    const limit = Math.max(maxSections, queryActs.size > 1 ? queryActs.size * 5 : 8);
    const hits = withoutCorrectedNotes(this.search(effectiveQuery, { maxSections: limit, zone, characterName }), this.sections);
    if (!hits.length) return [];

    const qualifies = (hit) => {
      if (!hit) return false;
      const topicalScore = hit.topicalScore ?? hit.score;
      const topicalHits = hit.topicalHits ?? 0;
      if (topicalScore < 3 || topicalHits < 2) return false;
      // A named reward can answer “which quest” without repeating “quest”.
      const impliedQuest = nonActTokens.includes('quest') && !/\bquest\b/i.test(hit.body);
      const coverage = Math.min(1, topicalHits / Math.max(1, nonActTokens.length - Number(impliedQuest)));
      if (coverage < 0.45) return false;
      if (hit.score < 6 && !(topicalHits >= 3 && coverage >= 0.75 && topicalScore >= 3)) return false;
      const secTokens = tokenize(`${hit.heading} ${hit.body} ${(hit.tags || []).join(' ')}`);
      const nonZoneMatched = nonActTokens.filter((tok) => !zoneTokens.has(tok) && secTokens.has(tok)).length;
      if (zoneTokens.size > 0 && nonZoneMatched < 1 && coverage < 0.8) return false;
      return true;
    };

    // A note that only shares some words with the question, or lies in the player's zone, is no answer to it.
    const isAboutAnAct = queryActs.size > 0 && !/\bendgame\b/i.test(effectiveQuery);
    const topical = hits.filter((hit) => qualifies(hit) && !answersOppositeQuestion(effectiveQuery, hit) && !(isAboutAnAct && isEndgameNote(hit)) &&
      (inOneOfItsActs || queryActs.size !== 1 || holdsFactsForAct(facts, hit, [...queryActs][0])));
    // The permanent campaign pickup is the answer to a location question, not
    // a mechanic that can change the same stat (for example Chaos Inoculation).
    const origin = effectiveQuery.match(/^(?:where (?:do|can|could) i (?:get|find|unlock)|which (?:quest|boss|encounter) (?:gives?|grants?)) (?:the )?permanent (max(?:imum)? mana|stun threshold)(?: (?:buff|bonus|reward))?(?: in act \w+)?[?.!]*$/i);
    const soughtReward = origin && (/mana/i.test(origin[1])
      ? { line: /\bNavali\b.*\bmaximum mana\b/i, act: '4' }
      : { line: /\bServi\b.*\bstun threshold\b/i, act: '3' });
    if (soughtReward && !topical.some(hit => hit.sourceFile === PERSONAL_FILE && holdsAnswer([hit]))) {
      if (queryActs.size && !queryActs.has(soughtReward.act)) return [];
      const reward = this.sections.filter(note => note.sourceFile === 'poe2_campaign_buffs.md'
        && extractActNumbers(note.heading).has(soughtReward.act))
        .map(note => ({ ...note, body: note.body.split('\n').filter(line => soughtReward.line.test(line)).join('\n') }))
        .filter(note => note.body);
      return reward;
    }

    // Compare the actual reward lines across acts. Broad questions often
    // score incidental words in an unrelated section higher than the source.
    const rewardQuery = effectiveQuery.replace(/\bwithout (?:using |wearing )?(?:a |any )?charms?\b/gi, '');
    const sourceQuestion = rewardQuery.replace(/\b(?:boss|quest|encounter)\s+or\s+(?:boss|quest|encounter)\b/gi, 'encounter');
    const requiresOneSource = (/\bwhich (?:boss|encounter)\b/i.test(sourceQuestion)
      || /\b(?:boss|quest|encounter)\b(?!\s+rewards\b)/i.test(sourceQuestion))
      && !/\b(?:or|either|(?:every|all|each)\s+quest rewards?)\b/i.test(sourceQuestion);
    if ((!queryActs.size || requiresOneSource || /\bquest rewards\b/i.test(sourceQuestion)) && !/\b(?:endgame|tattoos?|boons?|shrine choices?)\b/i.test(effectiveQuery)
        && !topical.some(hit => hit.sourceFile === 'personal_notes.md' && holdsAnswer([hit]))) {
      const passives = /\bpassive (?:skill )?points?\b/i.test(effectiveQuery) && /\b(?:quests?|boss(?:es)?)\b/i.test(effectiveQuery);
      if (passives && /\batlas\b/i.test(effectiveQuery)) return [];
      const rewards = [];
      if (passives) rewards.push(/\+2 Weapon Set Passive Skill Points/i);
      if (/\bresistances?\b/i.test(effectiveQuery) && /\b(?:quest\w*|permanent|bonuses|gives?|grants?|drops?|awards?|provides?|yields?|offers?|rewards?|kill for)\b/i.test(effectiveQuery)) {
        if (/\bcharms?\b/i.test(rewardQuery)) return [];
        if (!/\b(?:cold|fire|lightning|chaos)\b/i.test(effectiveQuery)) rewards.push(/\+10% (?:Cold|Fire|Lightning) Resistance/i);
        for (const [element] of effectiveQuery.matchAll(/\b(?:cold|fire|lightning)\b/gi)) {
          rewards.push(new RegExp('\\+10% ' + element + ' Resistance', 'i'));
        }
      }
      if (rewards.length && !/\b(?:how many|total)\b/i.test(effectiveQuery)) {
        if (/\bspirit\b/i.test(effectiveQuery)) rewards.push(/Maximum Spirit/i);
        if (/\blife\b/i.test(effectiveQuery)) rewards.push(/Maximum Life/i);
        const notes = this.sections.filter(note => note.sourceFile === 'poe2_campaign_buffs.md' && !isEndgameNote(note)
          && (!queryActs.size || [...queryActs].some(act => extractActNumbers(note.heading).has(act))));
        const places = notes.flatMap(note => (note.zone || '').toLowerCase().split(/,\s*/))
          .filter(place => place && effectiveQuery.toLowerCase().includes(place));
        const rewardFacts = readAskedFacts(rewardQuery);
        const coversLine = line => !findMissingFacts(rewardFacts, [{ heading: '', body: line }]).length;
        const sources = notes.map(note => ({ ...note, body: note.body.split('\n').filter(line =>
          (!places.length || places.some(place => line.toLowerCase().includes(place))) && (requiresOneSource ? rewards.every(re => re.test(line)) && coversLine(line) : rewards.some(re => re.test(line)))).join('\n') }))
          .filter(note => note.body);
        if (sources.length && !findMissingFacts(rewardFacts, sources).length && rewards.every(re => sources.some(note => re.test(note.body)))) return sources;
        if (requiresOneSource || places.length || rewards.length > 1) return [];
      }
    }
    // For a broad elemental-resistance reward question, the per-act and Expedition
    // sources are more complete than the mechanics summary (which lists base rewards).
    if (!queryActs.size && /\bpermanent\b/i.test(effectiveQuery) && /\belemental resistances?\b/i.test(effectiveQuery)
        && !/\b(?:cold|fire|lightning|chaos|endgame|atlas|expedition|penalt(?:y|ies)|boss|cap)\b/i.test(effectiveQuery)
        && !topical.some(hit => hit.sourceFile === PERSONAL_FILE && holdsAnswer([hit]))) {
      const rewardLines = this.sections.filter(note => note.sourceFile === 'poe2_campaign_buffs.md')
        .map(note => ({ ...note, body: note.body.split('\n').filter(line => !NOTE_META_RE.test(line)
          && /\b(?:cold|fire|lightning|elemental) resistances?\b|\btattoo shrines\b/i.test(line)).join('\n') }))
        .filter(note => note.body);
      if (rewardLines.length) return rewardLines;
    }
    // Life recovery from flasks isn't a bonus to maximum Life.
    const wantsLife = /\bpermanent\b/i.test(effectiveQuery) && /\blife\b/i.test(effectiveQuery) && !/\b(?:flasks?|recovery|regen\w*)\b/i.test(effectiveQuery);
    if (wantsLife && !queryActs.size && facts.flat().every((word) => ['maximum', 'life'].includes(word))) {
      // A broad reward question can score below a nearby flask note. Match the reward lines themselves.
      const rewards = this.sections.filter((note) => note.sourceFile === 'poe2_campaign_buffs.md')
        .map((note) => ({ ...note, body: note.body.split('\n').filter((line) => !NOTE_META_RE.test(line) && /\b(?:maximum life|Expedition remnant)\b/i.test(line)).join('\n') }))
        .filter((note) => note.body);
      if (rewards.length && !topical.some((hit) => hit.sourceFile === 'personal_notes.md' && holdsAnswer([hit]))) return rewards;
    }
    const complete = topical.filter((hit) => holdsAnswer([hit]) && (!wantsLife || /\bmax(?:imum)? life\b/i.test(hit.body)));
    if (wantsLife && !complete.length) return [];
    const qualified = complete.length && queryActs.size < 2 ? complete : topical;
    if (!qualified.length || (!complete.length && !queryActs.size)) return [];

    if (queryActs.size >= 2) {
      const sectionsByAct = new Map();
      for (const hit of qualified) {
        const secActs = extractActNumbers(`${hit.heading} ${(hit.tags || []).join(' ')}`);
        for (const a of queryActs) {
          if (secActs.has(a)) {
            if (!sectionsByAct.has(a)) sectionsByAct.set(a, []);
            sectionsByAct.get(a).push(hit);
          }
        }
      }
      // Require FULL coverage of all requested Acts so "Acts 1, 2, and 3" never returns only Acts 1 and 2!
      if (sectionsByAct.size < queryActs.size) {
        return [];
      }
      const orderedActs = [...queryActs].sort((a, b) => Number(a) - Number(b));
      const unique = [];
      const seenIds = new Set();
      for (const a of orderedActs) {
        for (const sec of (sectionsByAct.get(a) || []).slice(0, 3)) {
          if (sec && !seenIds.has(sec.id)) {
            seenIds.add(sec.id);
            unique.push(sec);
          }
        }
      }
      return holdsAnswer(unique) ? unique : [];
    }
    if (queryActs.size === 1) {
      const targetAct = [...queryActs][0];
      const top = qualified[0];
      const siblingHits = qualified.filter((h) => {
        if (h.sourceFile !== top.sourceFile) return false;
        const secActs = extractActNumbers(`${h.heading} ${(h.tags || []).join(' ')}`);
        return secActs.has(targetAct);
      });
      if (siblingHits.length > 1) return holdsAnswer(siblingHits.slice(0, 3)) ? siblingHits.slice(0, 3) : [];
      if (!complete.length) return [];
    }
    if (!queryActs.size && this.fitsSeveralActs(qualified, nonActTokens, effectiveQuery)) {
      // "Permanent buffs list" names no Act: answering with the first one alone would hide the others.
      const perAct = Array.from({ length: ACT_COUNT }, (_, i) => this.selectAutoAnswerHits(`${effectiveQuery} act ${i + 1}`, { characterName, inOneOfItsActs: true })).flat();
      const all = [...perAct, ...qualified.filter(isEndgameNote)];
      return all.filter((hit, i) => all.findIndex((other) => other.id === hit.id) === i);
    }
    // A tattoo offering Cold and another reward mentioning resistance can
    // match the same keywords as the guaranteed +10% Cold Resistance bonus.
    const element = effectiveQuery.match(/\b(cold|fire|lightning) resistance\b/i)?.[0].toLowerCase();
    const best = element && !queryActs.size && !qualified.some(hit => hit.sourceFile === 'personal_notes.md')
      ? qualified.find(hit => hit.body.toLowerCase().includes(element)) || qualified[0]
      : qualified[0];
    if (queryActs.size || /\bendgame\b/i.test(effectiveQuery)) return [best];
    if (!isEndgameNote(best)) {
      const boon = qualified.find(hit => hit.sourceFile === best.sourceFile && isEndgameNote(hit));
      return boon && /\bpermanent bonuses\b/i.test(effectiveQuery) ? [best, boon] : [best];
    }
    // "Which permanent bonuses give Life?" asks for the campaign too: what the endgame adds is only the last part of the answer.
    // Its Acts give Fire, Cold and Lightning Resistance one by one.
    const campaignFacts = facts.map((fact) => (fact.includes('resistance') ? fact.filter((word) => word !== 'elemental') : fact));
    const actNotes = this.sections.filter((note) => note.sourceFile === best.sourceFile && (!wantsLife || /\bmax(?:imum)? life\b/i.test(note.body)) && isNoteFor(note, characterName) && extractActNumbers(`${note.heading} ${(note.tags || []).join(' ')}`).size && !findMissingFacts(campaignFacts, [note]).length);
    return [...actNotes, best];
  }

  fitsSeveralActs(hits, topicTokens, query) {
    const [top] = hits;
    const nearPlayer = top.score > top.topicalScore; // the zone the player stands in decided the order
    if (nearPlayer && !/\b(?:all|every|each|list|complete|full|(?:which|what)\s+acts?)\b/i.test(query)) return false;
    // "Campaign" or "quest" stands in some of the notes only by chance.
    const topics = topicTokens.filter((token) => !['campaign', 'quest'].includes(token));
    const matches = (hit) => {
      const words = tokenize(`${hit.heading} ${hit.body} ${(hit.tags || []).join(' ')}`);
      return topics.filter((token) => words.has(token) || hit.heading.toLowerCase().includes(token)).length;
    };
    const actsOf = (hit) => [...extractActNumbers(`${hit.heading} ${(hit.tags || []).join(' ')}`)].join();
    if (!actsOf(top)) return false;
    const best = matches(top);
    return hits.some((hit) => actsOf(hit) && actsOf(hit) !== actsOf(top) && matches(hit) >= best);
  }

  formatAutoAnswerResponse(hits, effectiveQuery) {
    if (!Array.isArray(hits) || !hits.length) return null;
    const playerHits = hits.map(sec => ({ ...sec, body: stripSourceLines(sec.body) }));
    const primary = playerHits[0];
    const answer = playerHits.length === 1
      ? `**From Your PoE2 Knowledge Base — ${primary.heading}**\n\n${primary.body}`
      : playerHits.map((sec) => `**From Your PoE2 Knowledge Base — ${sec.heading}**\n\n${sec.body}`).join('\n\n---\n\n');
    return {
      provider: 'local-kb',
      model: 'Personal PoE2 KB',
      answeredFromKb: true,
      kbCitations: hits.map((sec) => sec.heading),
      transcript: effectiveQuery,
      answer,
      tldr: summarizeNote(primary, effectiveQuery || '', playerHits),
      sources: [],
    };
  }

  formatContext(query, opts = {}) {
    const hits = withoutCorrectedNotes(this.search(query, { ...opts, strictActScope: true }), this.sections);
    if (!hits.length) return '';
    return hits.map((sec) => `[${sec.sourceFile} :: ${sec.heading}]\n${sec.body}`).join('\n\n');
  }

  publishEntry({ title, body, zone = '', tags = [], sourceQuestionId = '', answerRevision = null, characterName = '' }) {
    const cleanTitle = String(title || '').replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^#+\s*/, '');
    const cleanBody = String(body || '')
      .replace(/\r\n?/g, '\n')
      .replace(/^(#{1,2})(\s+)/gm, '###$2')
      .trim();
    if (!cleanTitle || !cleanBody) {
      throw new Error('Title and body are required to save a Knowledge Base note.');
    }
    const cleanQid = String(sourceQuestionId || '').replace(/[\r\n]+/g, ' ').trim();
    const cleanRev = Number.isInteger(Number(answerRevision)) && Number(answerRevision) > 0 ? Number(answerRevision) : null;

    const cleanCharacter = String(characterName || '').replace(/\s+/g, ' ').trim();

    let existing;
    try {
      existing = readPersonalNotes(this.personalNotesPath).replace(/\r\n?/g, '\n').trimEnd();
    } catch (err) {
      throw new Error('Your saved notes cannot be read right now, so nothing was changed. Close other programs that use the notes file and try again.', { cause: err });
    }
    if (!existing) existing = '# Personal PoE2 Knowledge Base Notes\n\nSaved AI answers and custom PoE2 notes appear here.';

    const metaLines = [];
    if (zone && String(zone).trim()) metaLines.push(`- **Zone:** ${String(zone).replace(/[\r\n]+/g, ' ').trim()}`);
    const cleanTags = Array.isArray(tags)
      ? tags.map((t) => String(t).replace(/[\r\n]+/g, ' ').trim()).filter(Boolean)
      : String(tags || '').split(',').map((t) => t.replace(/[\r\n]+/g, ' ').trim()).filter(Boolean);
    if (cleanTags.length) metaLines.push(`- **Tags:** ${cleanTags.join(', ')}`);
    if (cleanQid) metaLines.push(`- **QuestionId:** ${cleanQid}`);
    if (cleanRev) metaLines.push(`- **Revision:** ${cleanRev}`);
    if (cleanCharacter) metaLines.push(`- **Character:** ${cleanCharacter}`);
    metaLines.push(`- **Saved:** ${new Date().toISOString().slice(0, 10)}`);

    const newSection = `## ${cleanTitle}\n${metaLines.join('\n')}\n\n${cleanBody}`;

    // Supersede any previous personal_notes section with the same QuestionId or identical heading
    // so corrected answers replace obsolete advice cleanly instead of leaving duplicate sections!
    const rawLines = existing.split('\n');
    const preamble = [];
    const blocks = [];
    let curBlock = null;
    for (const ln of rawLines) {
      if (ln.startsWith('## ')) {
        if (curBlock) blocks.push(curBlock);
        curBlock = { heading: ln.replace(/^##\s+/, '').trim(), lines: [ln] };
      } else if (curBlock) {
        curBlock.lines.push(ln);
      } else {
        preamble.push(ln);
      }
    }
    if (curBlock) blocks.push(curBlock);

    // Enforce monotonic revision handling when matching QuestionId exists (never downgrade a newer revision!),
    // and supersede older revisions with the same QuestionId!
    let newerExistingRev = 0;
    const keptBlocks = [];
    for (const b of blocks) {
      const bText = b.lines.join('\n');
      const bQidMatch = bText.match(/(?:^|\n)\s*(?:-\s*)?(?:\*\*QuestionId:\*\*|QuestionId:)\s*([^\n]+)/i);
      const bQid = bQidMatch ? bQidMatch[1].trim() : '';
      if (cleanQid && bQid && bQid === cleanQid) {
        const bRevMatch = bText.match(/(?:^|\n)\s*(?:-\s*)?(?:\*\*Revision:\*\*|Revision:)\s*(\d+)/i);
        const bRev = bRevMatch ? Number(bRevMatch[1]) : 0;
        if (cleanRev > 0 && bRev > cleanRev) {
          newerExistingRev = Math.max(newerExistingRev, bRev);
          keptBlocks.push(b);
        }
        continue;
      }
      keptBlocks.push(b);
    }
    if (newerExistingRev > 0) {
      const existingNewer = this.sections.find((s) => s.sourceFile === PERSONAL_FILE && s.sourceQuestionId === cleanQid);
      if (existingNewer) return existingNewer;
    }

    const parts = [preamble.join('\n').trimEnd(), ...keptBlocks.map((b) => b.lines.join('\n').trimEnd()), newSection].filter(Boolean);
    const content = `${parts.join('\n\n')}\n`;
    atomicWriteText(this.personalNotesPath, content);
    this._setPersonalNotes(content);

    const matchingCreated = this.sections.filter((s) =>
      s.sourceFile === PERSONAL_FILE && (
        (cleanQid && s.sourceQuestionId === cleanQid) ||
        (!cleanQid && s.heading === cleanTitle)
      )
    );
    const created = matchingCreated.length ? matchingCreated[matchingCreated.length - 1] : null;
    return created || {
      id: sha256(`personal_notes.md::${cleanQid || cleanTitle}`).slice(0, 12),
      sourceFile: PERSONAL_FILE,
      heading: cleanTitle,
      body: cleanBody,
      zone: zone || null,
      tags: cleanTags,
      ...(cleanQid ? { sourceQuestionId: cleanQid } : {}),
      ...(cleanCharacter ? { characterName: cleanCharacter } : {}),
    };
  }
}

// Bundled read-only game notes; no provider, model, or route can amend this file.
function coachLessonsForPrompt() {
  const guide = require('../kb/coach_lessons.json');
  if (guide.schema !== 1 || guide.gameVersion !== '1.0' || !Array.isArray(guide.lessons)) return '';
  return guide.lessons.map(row => row?.text).filter(text => typeof text === 'string' && text.length <= 800)
    .slice(0, 20).map(text => '- ' + text).join('\n');
}

const { getSharedPoe2LocalIndex } = require('./coach-packs/poe2-1.0');
const { selectCoachCardsForPrompt, exactLocalPoE2Evidence } = require('./coach-context');

module.exports = { getSharedPoe2LocalIndex, selectCoachCardsForPrompt, exactLocalPoE2Evidence, KnowledgeBase, coachLessonsForPrompt, atomicWriteText, sha256, extractActNumbers, stripSourceLines };

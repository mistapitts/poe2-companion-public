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
const ACT_NUMBER_RE = new RegExp(`^(?:\\d+|[ivx]+|${ACT_NUMBER_WORDS.join('|')})(?![\\w%'\u2019]|\\.\\d)`);
const ACT_RANGE_SEPARATOR_RE = /^\s*(?:[-\u2013\u2014]|(?:to|through|thru|until|till|up\s+to)\b)\s*(?:acts?\b\s*|acts?(?=\d))?/;
const ACT_LIST_SEPARATOR_RE = /^\s*(?:,\s*(?:(?:and|or|plus)\b|&)?|&|\+|\/|(?:and|or|plus)\b)\s*(?:acts?\b\s*|acts?(?=\d))?/;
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
      const next = separator ? readNumber(pos + separator[0].length) : null;
      if (!next) break;
      if (range || (between && /^\s*and\b/.test(separator[0]))) {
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

    if (fs.existsSync(this.personalNotesPath) && fs.statSync(this.personalNotesPath).isFile()) {
      const text = fs.readFileSync(this.personalNotesPath, 'utf8');
      this._parseMarkdown('personal_notes.md', text);
    }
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
    return this.sections.map((s) => ({ ...s }));
  }

  findByZone(zoneName) {
    if (!zoneName) return [];
    const target = String(zoneName).trim().toLowerCase();
    if (!target) return [];
    return this.sections.filter((sec) => {
      const z = (sec.zone || '').toLowerCase();
      const h = sec.heading.toLowerCase();
      return (z && (z.includes(target) || target.includes(z))) || h.includes(target);
    });
  }

  search(query, { maxSections = 4, zone = null } = {}) {
    const qTokens = tokenize(query);
    if (qTokens.size === 0 && !zone) {
      return this.sections.slice(0, maxSections);
    }

    const queryActs = extractActNumbers(query);
    const unsupportedActQuery = hasUnsupportedActReference(query);
    const zoneLower = zone ? String(zone).trim().toLowerCase() : '';
    const scored = [];

    for (let idx = 0; idx < this.sections.length; idx++) {
      const sec = this.sections[idx];
      const headingLower = sec.heading.toLowerCase();
      const secActs = extractActNumbers(`${sec.heading} ${(sec.tags || []).join(' ')}`);
      let sharesAct = false;
      if (unsupportedActQuery && queryActs.size === 0 && secActs.size > 0) {
        continue;
      }
      if (queryActs.size > 0 && secActs.size > 0) {
        sharesAct = [...queryActs].some((a) => secActs.has(a));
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

    scored.sort((a, b) => b.score - a.score || b.topicalScore - a.topicalScore || a.idx - b.idx);
    return scored.slice(0, maxSections).map((item) => ({ ...item.sec, score: item.score, topicalScore: item.topicalScore, topicalHits: item.topicalHits }));
  }

  selectAutoAnswerHits(query, { zone = null, maxSections = 2 } = {}) {
    const effectiveQuery = String(query || '').trim();
    if (!effectiveQuery) return [];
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
    const qTokens = tokenize(effectiveQuery);
    const nonActTokens = [...qTokens].filter((tok) => tok !== 'act' && tok !== 'acts' && !/^[1-6]$/.test(tok) && !/^act[1-6]$/.test(tok));
    if (nonActTokens.length < 2) return [];
    const queryActs = extractActNumbers(effectiveQuery);
    const facts = readAskedFacts(effectiveQuery);
    const holdsAnswer = (notes) => !findMissingFacts(facts, notes).length;
    const zoneTokens = tokenize(zone || '');
    const limit = Math.max(maxSections, queryActs.size > 1 ? queryActs.size * 5 : 8);
    const hits = this.search(effectiveQuery, { maxSections: limit, zone });
    if (!hits.length) return [];

    const qualifies = (hit) => {
      if (!hit) return false;
      const topicalScore = hit.topicalScore ?? hit.score;
      const topicalHits = hit.topicalHits ?? 0;
      if (topicalScore < 3 || topicalHits < 2) return false;
      const coverage = topicalHits / nonActTokens.length;
      if (coverage < 0.45) return false;
      if (hit.score < 6 && !(topicalHits >= 3 && coverage >= 0.75 && topicalScore >= 3)) return false;
      const secTokens = tokenize(`${hit.heading} ${hit.body} ${(hit.tags || []).join(' ')}`);
      const nonZoneMatched = nonActTokens.filter((tok) => !zoneTokens.has(tok) && secTokens.has(tok)).length;
      if (zoneTokens.size > 0 && nonZoneMatched < 1 && coverage < 0.8) return false;
      return true;
    };

    // A note that only shares some words with the question, or lies in the player's zone, is no answer to it.
    const topical = hits.filter(qualifies);
    const complete = topical.filter((hit) => holdsAnswer([hit]));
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
      const perAct = Array.from({ length: ACT_COUNT }, (_, i) => this.selectAutoAnswerHits(`${effectiveQuery} act ${i + 1}`)).flat();
      return perAct.filter((hit, i) => perAct.findIndex((other) => other.id === hit.id) === i);
    }
    return [qualified[0]];
  }

  fitsSeveralActs(hits, topicTokens, query) {
    const [top] = hits;
    const nearPlayer = top.score > top.topicalScore; // the zone the player stands in decided the order
    if (nearPlayer && !/\b(?:all|every|each|list|complete|full|(?:which|what)\s+acts?)\b/i.test(query)) return false;
    // "Campaign" stands in some of the notes only by chance.
    const topics = topicTokens.filter((token) => token !== 'campaign');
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
    const primary = hits[0];
    const qTokens = tokenize(effectiveQuery || '');
    const bullets = primary.body.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('-'));
    let bestBullet = bullets[0] || primary.body.slice(0, 140);
    if (bullets.length > 1 && qTokens.size > 0) {
      let bestScore = -1;
      for (const b of bullets) {
        const bTokens = tokenize(b);
        let sc = 0;
        for (const tok of qTokens) {
          if (bTokens.has(tok)) sc += 2;
        }
        if (sc > bestScore) {
          bestScore = sc;
          bestBullet = b;
        }
      }
    }
    const answer = hits.length === 1
      ? `**From Your PoE2 Knowledge Base — ${primary.heading}**\n\n${primary.body}`
      : hits.map((sec) => `**From Your PoE2 Knowledge Base — ${sec.heading}**\n\n${sec.body}`).join('\n\n---\n\n');
    return {
      provider: 'local-kb',
      model: 'Personal PoE2 KB',
      answeredFromKb: true,
      kbCitations: hits.map((sec) => sec.heading),
      transcript: effectiveQuery,
      answer,
      tldr: bestBullet.replace(/^-\s*/, '').replace(/\*\*/g, ''),
      sources: [],
    };
  }

  formatContext(query, opts = {}) {
    const hits = this.search(query, opts);
    if (!hits.length) return '';
    return hits.map((sec) => `[${sec.sourceFile} :: ${sec.heading}]\n${sec.body}`).join('\n\n');
  }

  publishEntry({ title, body, zone = '', tags = [], sourceQuestionId = '', answerRevision = null }) {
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

    let existing = '';
    if (fs.existsSync(this.personalNotesPath)) {
      existing = fs.readFileSync(this.personalNotesPath, 'utf8').replace(/\r\n?/g, '\n').trimEnd();
    } else {
      existing = '# Personal PoE2 Knowledge Base Notes\n\nSaved AI answers and custom PoE2 notes appear here.';
    }

    const metaLines = [];
    if (zone && String(zone).trim()) metaLines.push(`- **Zone:** ${String(zone).replace(/[\r\n]+/g, ' ').trim()}`);
    const cleanTags = Array.isArray(tags)
      ? tags.map((t) => String(t).replace(/[\r\n]+/g, ' ').trim()).filter(Boolean)
      : String(tags || '').split(',').map((t) => t.replace(/[\r\n]+/g, ' ').trim()).filter(Boolean);
    if (cleanTags.length) metaLines.push(`- **Tags:** ${cleanTags.join(', ')}`);
    if (cleanQid) metaLines.push(`- **QuestionId:** ${cleanQid}`);
    if (cleanRev) metaLines.push(`- **Revision:** ${cleanRev}`);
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
      const existingNewer = this.sections.find((s) => s.sourceFile === 'personal_notes.md' && s.sourceQuestionId === cleanQid);
      if (existingNewer) return existingNewer;
    }

    const parts = [preamble.join('\n').trimEnd(), ...keptBlocks.map((b) => b.lines.join('\n').trimEnd()), newSection].filter(Boolean);
    atomicWriteText(this.personalNotesPath, `${parts.join('\n\n')}\n`);
    this.reload();

    const matchingCreated = this.sections.filter((s) =>
      s.sourceFile === 'personal_notes.md' && (
        (cleanQid && s.sourceQuestionId === cleanQid) ||
        (!cleanQid && s.heading === cleanTitle)
      )
    );
    const created = matchingCreated.length ? matchingCreated[matchingCreated.length - 1] : null;
    return created || {
      id: sha256(`personal_notes.md::${cleanQid || cleanTitle}`).slice(0, 12),
      sourceFile: 'personal_notes.md',
      heading: cleanTitle,
      body: cleanBody,
      zone: zone || null,
      tags: cleanTags,
      ...(cleanQid ? { sourceQuestionId: cleanQid } : {}),
    };
  }
}

module.exports = { KnowledgeBase, atomicWriteText, sha256, extractActNumbers };

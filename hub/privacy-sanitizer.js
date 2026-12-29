/**
 * The ONE text sanitizer for anything that can leave this PC or be pasted in public:
 * the diagnostic log bundle, Build Coach feedback drafts, and renderer feedback previews.
 *
 * It is dependency-free so the same file is `require`d by Node (hub + Electron main) and loaded with a
 * plain <script> tag by the sandboxed renderer (`window.POE2_PRIVACY`). Never fork these rules per caller.
 */
(function attachPrivacySanitizer(factory) {
  const api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (typeof window === 'object' && window) window.POE2_PRIVACY = api;
}(function createPrivacySanitizer() {
  const MAX_INPUT_CHARS = 200_000;
  const CUT_MARK = '...[truncated]';

  const TAGS = {
    log: {
      key: '[REDACTED_KEY]',
      token: '[REDACTED_JWT]',
      secret: '[REDACTED]',
      email: '[REDACTED_EMAIL]',
      account: '[REDACTED_ACCOUNT]',
      query: '[REDACTED_QUERY]',
      name: '[REDACTED_NAME]',
    },
    feedback: {
      key: '[redacted-key]',
      token: '[redacted-token]',
      secret: '[redacted]',
      email: '[redacted-email]',
      account: '[redacted-account]',
      query: '[redacted]',
      name: '[redacted]',
    },
  };

  // Object keys whose VALUE is a secret, a private free-text note, or a private location.
  const SECRET_KEY_RE =
    /(api[_-]?key|passphrase|password|secret|token|cookie|authorization|bearer|credential|poesessid|rawxml|raw_xml|clientsecret|client_secret|whisper|email|account|buildcard|notes|customurl|huburl|webhook|savedbuildpath|savedbuildfile|buildfile|buildsdir|pobfilepath|clientlogpath|installdir|customdir|filepath)/i;

  // Object keys that hold a person's or character's identity. Covers today's field names AND the bare
  // `character` / `char` / `player` keys written by older app versions that are still in the saved log.
  const IDENTITY_KEYS = new Set([
    'character', 'characters', 'charactername', 'characterkey', 'characterid',
    'char', 'chars', 'charname', 'charkey', 'activechar', 'activecharname',
    'player', 'players', 'playername', 'username', 'user', 'ign', 'nickname', 'displayname',
    'seller', 'sellername', 'sender', 'sendername', 'buyer', 'buyername', 'hero', 'heroname',
  ]);
  const IDENTITY_KEY_SUFFIX_RE = /(?:character|charactername|characterkey|charname|charkey|playername|sellername|username)$/;
  // Inside an identity object (e.g. `autoCharacter: { name, level }`) these nested fields are the identity itself.
  const NESTED_IDENTITY_KEYS = new Set(['name', 'id', 'key', 'label', 'title', 'slug']);

  // Placeholder names the app itself uses when nothing is known — never a real person.
  const GENERIC_NAME_RE = /^(?:exile|player|unknown|unknown exile|your character|character|default|none|null|undefined)$/i;
  const HIDEOUT_OWNER_WORD_RE = /^(?:player|friend|seller|buyer|trader|someone|somebody|else|other|owner|everyone|guild|exile|it|that|this|what|where|who|here|there|he|she|let)$/i;
  const GENERIC_OS_USER_RE = /^(?:user|users|admin|administrator|owner|default|defaultuser\d*|public|guest|home|root|system|runneradmin|runner)$/i;

  // PoB2's own files. Every other .xml or .build file is a build, and players name those after themselves.
  const PROGRAM_FILE_RE = /^(?:(?:pob2?|path of building)(?:'s)?\s+)?(?:settings|manifest)\.xml$/i;
  // In "could not read My Hero Build.xml" the name starts behind the last word that belongs to the message, and small
  // words right after it ("saved to the file ...") belong to the message too.
  const MESSAGE_WORDS = new Set(`open opened opening opens read reading reads load loaded loading loads reload reloaded save saving saves write writes
    writing wrote written import imported importing imports export exported exporting exports delete deleted deleting remove removed rename renamed copy
    copied move moved parse parsed parsing find found finding use used using uses see saw seen got gets has have had is are was were be been am do does
    did can cannot could would should will may might must not never i you we they he she it when while because why how what which where if after before
    then but so than error failed fails failing missing invalid corrupt corrupted broken file files named called select selected choose chose pick picked
    compare compared try tried trying update updated create created creating share shared send sent attached upload uploaded says said shows`.split(/\s+/));
  const SMALL_WORDS_RE = /^(?:an?|the|my|your|his|her|their|our|its|this|that|to|from|of|into?|on|at|for|with|by|as|and|or|saved|builds?|pob2?)$/;

  const escapeRegExp = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  function dropHomePath(text, home) {
    if (typeof home !== 'string') return text;
    const drive = /^[A-Za-z]:[\\/]/.test(home);
    const unc = /^[\\/]{2}[^\\/]/.test(home);
    const windows = drive || unc;
    const separator = windows ? /[\\/]+/ : /\/+/;
    home = home.replace(windows ? /[\\/]+$/ : /\/+$/, '');
    if (!home || !(windows ? separator.test(home) : home.startsWith('/'))) return text;
    // Keep the existing Users/<USER> and home/<USER> form for standard profiles.
    if (windows ? /^[A-Za-z]:[\\/]+Users[\\/]+[^\\/]+$/i.test(home) : /^\/(?:Users|home)\/[^/]+$/.test(home)) return text;

    const joiner = windows ? '[\\\\/]+' : '/';
    const body = (unc ? '[\\\\/]{2,}' : '') +
      (unc ? home.replace(separator, '') : home).split(separator).map(escapeRegExp).join(joiner);
    const before = '(^|[\\s"\'(=,:\\[<{]|file:/{2,3})';
    const after = '(?=$|[\\\\/\\s"\',;:)\\]}!?<>]|\\.(?![\\p{L}\\p{N}_-]))';
    return text.replace(new RegExp(before + body + after, windows ? 'giu' : 'gu'), '$1<HOME>');
  }

  function normalizeKey(key) {
    return String(key == null ? '' : key).toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  function isSecretKey(key) {
    return SECRET_KEY_RE.test(String(key == null ? '' : key));
  }

  function isIdentityKey(key) {
    const k = normalizeKey(key);
    return Boolean(k) && (IDENTITY_KEYS.has(k) || IDENTITY_KEY_SUFFIX_RE.test(k));
  }

  function isNestedIdentityKey(key) {
    return NESTED_IDENTITY_KEYS.has(normalizeKey(key));
  }

  function toNameList(names, genericRe) {
    const seen = new Set();
    const out = [];
    for (const raw of Array.isArray(names) ? names : [names]) {
      const name = String(raw == null ? '' : raw).trim();
      if (name.length < 3 || name.length > 120 || genericRe.test(name)) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(name);
    }
    // Longest first so "Hero_Alt" is removed whole instead of leaving "_Alt" behind.
    return out.sort((a, b) => b.length - a.length);
  }

  function replaceWholeName(text, name, replacement) {
    // Unicode-aware edges: `\b` misses names that start/end with accented or non-Latin letters.
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(name)}(?![\\p{L}\\p{N}])`, 'giu');
    return text.replace(re, () => replacement);
  }

  /** The file name at the end of a sentence. File names may hold spaces, so rather a word too many is removed than half a name kept. */
  function readBareFileName(before) {
    const clause = before.match(/(?:[^\\/:*?"`<>|()[\]{},;=]|\([^()\\/:*?"<>|]{0,60}\)|\[[^[\]\\/:*?"<>|]{0,60}\])*$/)[0].replace(/^.*[.!]\s+/, '');
    const words = [...clause.matchAll(/\S+/g)];
    if (!words.length || /\s$/.test(clause)) return '';
    let first = words.length - 1;
    for (; first > 0; first -= 1) {
      const [word] = words[first - 1];
      const plain = word.toLowerCase();
      // "Mary Is Dead.xml": a word written like a title is part of the name.
      if ((word === plain || first === 1) && (MESSAGE_WORDS.has(plain) || /n['\u2019]t$/.test(plain))) break;
    }
    while (first < words.length - 1 && SMALL_WORDS_RE.test(words[first][0])) first += 1;
    return clause.slice(words[first].index);
  }

  /** Where the file name at the end of this text begins: after the last slash, the opening quote, or the message in front of it. */
  function findFileNameStart(before, nextChar) {
    const slash = Math.max(before.lastIndexOf('/'), before.lastIndexOf('\\'));
    const afterSlash = before.slice(slash + 1);
    // "and/or my build.xml" has a slash too, but only a path has a drive, a server or a known folder before it.
    const isPath = slash >= 0 && !/[:*?"<>|]/.test(afterSlash)
      && (!/\s/.test(afterSlash) || /(?<![A-Za-z])[A-Za-z]:[\\/]|[\\/]{2}|(?:<USER>|\b(?:Exports|BuildPlanner|Builds))[\\/]/i.test(before.slice(0, slash + 1)));
    if (isPath) return slash + 1;
    const quote = /["'`]/.test(nextChar) ? before.lastIndexOf(nextChar) : -1;
    if (quote >= 0 && !/[\p{L}\p{N}]/u.test(before[quote - 1] || '')) return quote + 1;
    return before.length - readBareFileName(before).length;
  }

  function dropBuildFileNames(text) {
    let out = '';
    let done = 0;
    for (const { 0: ending, index } of text.matchAll(/\.(?:xml|build)(?![\p{L}\p{N}])/giu)) {
      const nearby = text.slice(Math.max(done, index - 260), index);
      const before = nearby.slice(nearby.lastIndexOf('\n') + 1);
      const end = index + ending.length;
      const start = index - before.length + findFileNameStart(before, text[end] || '');
      if (start === index || PROGRAM_FILE_RE.test(text.slice(start, end))) continue;
      out += `${text.slice(done, start)}<BUILD_FILE>`;
      done = end;
    }
    return out + text.slice(done);
  }

  /** Shortens a cleaned text. The last word is dropped, because half a word may be half a name. */
  function cutText(text, maxLength) {
    // A text of exactly this length was cut by an older version, which did not mark it.
    if (text.length < maxLength) return text;
    return `${text.slice(0, maxLength - CUT_MARK.length).replace(/[\p{L}\p{N}_'-]+$/u, '').trimEnd()}${CUT_MARK}`;
  }

  /** "Mary...[truncated]" may be all that is left of Mary Ann. */
  function dropCutName(text, name, replacement) {
    const kept = text.slice(0, -CUT_MARK.length).trimEnd();
    for (const { index } of [...name.matchAll(/[^\p{L}\p{N}]+/gu)].reverse()) {
      const start = kept.length - index;
      if (index && kept.slice(start).toLowerCase() === name.slice(0, index).toLowerCase() && !/[\p{L}\p{N}]/u.test(kept[start - 1] || '')) {
        return `${kept.slice(0, start)}${replacement}${CUT_MARK}`;
      }
    }
    return text;
  }

  /**
   * Cleaning a text again changes nothing: a bug report is cleaned when its draft opens and once more when it is sent.
   * @param {unknown} raw
   * @param {{ names?: string[], usernames?: string[], style?: 'log'|'feedback', maxLength?: number }} [options]
   *   names     – character / seller names known to the caller; removed anywhere in the text
   *   usernames – operating-system account names; removed anywhere in the text
   *   maxLength – longer results are cut, after everything private is gone
   */
  function redactText(raw, { names = [], usernames = [], homePaths = [], style = 'feedback', maxLength = Infinity } = {}) {
    let s = String(raw == null ? '' : raw);
    if (!s) return s;
    if (s.length > MAX_INPUT_CHARS) {
      const kept = s.slice(0, MAX_INPUT_CHARS);
      // Nothing is cleaned yet, so not even a part of the last key, address or name may stay.
      s = `${kept.slice(0, Math.max(0, kept.lastIndexOf(' '), kept.lastIndexOf('\n')))}${CUT_MARK}`;
    }
    const tag = TAGS[style] || TAGS.feedback;

    // 1. URLs first, so a secret inside a query string is dropped with the whole query:
    //    user:password@host, query strings, and profile/character paths that carry account + character names
    s = s.replace(/(https?:\/\/)[^@\s/]+@/gi, (_m, p) => `${p}${tag.secret}@`);
    s = s.replace(/((?:https?:\/\/|\b(?:poe\.ninja|pathofexile\.com)(?=\/))[^\s?#"'<>]{0,300}?\/(?:view-profile|profile|characters?|account)\/)(?:\[redacted[^\]\r\n]*\]|[^\s?#"'<>)\]}]+)/gi, (_m, p) => `${p}${tag.secret}`);
    s = s.replace(/(https?:\/\/[^\s?#]{1,2000})\?(?:\[redacted[^\]\r\n]*\]|[^\s"'\])}>]+)/gi, (_m, p) => `${p}?${tag.query}`);

    // 2. Credentials
    s = s.replace(/\b(?:sk-[a-zA-Z0-9_-]{12,}|xai-[a-zA-Z0-9_-]{12,}|ek_[a-zA-Z0-9_-]{12,}|gsk_[a-zA-Z0-9]{16,}|hf_[a-zA-Z0-9]{16,}|pplx-[a-zA-Z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|AQ\.[0-9A-Za-z_-]{20,}|github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|xox[abeoprs]-[A-Za-z0-9-]{10,})\b/g, tag.key);
    s = s.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, tag.token);
    //    "Basic resistances" is no login: Basic is followed by base64, which mixes capitals and digits.
    s = s.replace(/(\bauth\w*["']?\s*[:=]\s*["']?)?((?:Bearer|Basic)\s+)([A-Za-z0-9._~+/=-]{8,})/gi, (all, header, scheme, value) => (
      !header && /^basic/i.test(scheme) && /^(?:(?:[A-Z]?[a-z]+|[A-Z]+)(?:[./-]+|$))+$/.test(value) ? all : `${header || ''}${scheme}${tag.secret}`));
    s = s.replace(/(POESESSID["']?\s*[:=]\s*["']?)[^\s;,"']+/gi, (_m, p) => `${p}${tag.secret}`);
    s = s.replace(
      /((?:ownerToken|(?:[a-z0-9_-]{1,40})?passphrase|password|passwd|pwd|api[_-]?key|client[_-]?secret|access[_-]?token|refresh[_-]?token|session[_-]?id|secret|token)["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|\[redacted[^\]\r\n]*\]|[^\r\n,}\]\s]+)/gi,
      (_m, p) => `${p}${tag.secret}`
    );

    // 3. Emails and GGG account handles (Name#1234), including non-Latin names
    s = s.replace(/(?<![\p{L}\p{N}_.+-])[\p{L}\p{N}_.+-]+@[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*\.[\p{L}]{2,}(?![\p{L}\p{N}_])/gu, () => tag.email);
    s = s.replace(/(?<![\p{L}\p{N}_])[\p{L}\p{N}_]{2,32}#\d{4,5}(?!\d)/gu, () => tag.account);

    for (const homePath of homePaths) s = dropHomePath(s, homePath);

    // 4. Operating-system user folders, including usernames with spaces. An apostrophe belongs to the name when the
    //    path goes on after it (Mary O'Brien); otherwise it is the quote that ends the path.
    //    On a server any folder can be a person's (\\nas\homes\Mary), so such a path goes completely.
    s = s.replace(/([A-Za-z]:[\\/]+(?:Users|Documents and Settings)[\\/]+)(?:[^\\/:\r\n",}\]]+(?=[\\/])|[^\\/:\r\n"',}\]]+)/gi, (_m, p) => `${p}<USER>`);
    s = s.replace(/(?:\bfile:|(?<![\\/:]))[\\/]{2,}[^\\/\s:"'<>]+[\\/]+(?:[^:\r\n",}\]]*[\\/])?[^\\/:\r\n"',}\]]*/gi, () => '<NETWORK_PATH>');
    s = s.replace(/(\/Users\/|\/home\/)(?:[^/:\r\n",}\]]+(?=\/)|[^/:\r\n"',}\]]+)/g, (_m, p) => `${p}<USER>`);

    // OneDrive also appears as a relative folder or a file URL. Match the full
    // directory component (including commas, periods and plural possessives like
    // "St. John's University", "Teachers' Credit Union" or "Smith, Jones & Partners LLP").
    // If preceded by a single quote, stop at the closing quote; otherwise only
    // hand back trailing prose starting at a sentence/message verb so no org
    // fragment can leak and no surrounding bug-report prose is dropped.
    s = s.replace(/(\bOneDrive(?:[ \t]|%20)+-(?:[ \t]|%20)+)(?!<ORGANIZATION>)([^\\/\r\n"<>“”]+?)(?=[\\/]|%2f|%5c|["<>“”\r\n]|$)/giu,
      (whole, prefix, folder, at, source) => {
        const hidden = prefix + '<ORGANIZATION>';
        const before = source.slice(0, at);
        const lastSingleQuote = before.search(/['‘][^'’\r\n]*$/);
        if (lastSingleQuote >= 0 && !/[\r\n]/.test(before.slice(lastSingleQuote))) {
          const closeIdx = folder.search(/['’](?!\p{L})/u);
          if (closeIdx >= 0) return hidden + folder.slice(closeIdx);
        }
        const rest = source.slice(at + whole.length);
        const hasPathSep = /^(?:[\\/]|%2f|%5c)/i.test(rest);
        // Detect prose sentence break (e.g. ". The DPS/EHP", " will not open. Then C:")
        const sentenceBreak = folder.match(/\.\s+(?:The|It|This|That|Then|When|After|Before|My|Our|But|And|However|Also|Still|Now)\b/);
        let cut = sentenceBreak ? sentenceBreak.index : -1;
        for (const word of folder.matchAll(/\s+([a-z]+(?:['’]t)?)\b/g)) {
          if (MESSAGE_WORDS.has(word[1]) || /^(?:\w+n['’]t|keeps?|kept|stops?|stopped|crashes|crashed|hangs|froze|freezes|throws|makes|causes|returns|will|would|failed|fails|also)$/.test(word[1])) {
            if (cut < 0 || word.index < cut) cut = word.index;
            break;
          }
        }
        if (cut > 0) return hidden + folder.slice(cut);
        if (hasPathSep) return hidden;
        const trailingPunct = folder.search(/[!?;:)\]}]+\s*$/);
        if (trailingPunct > 0) return hidden + folder.slice(trailingPunct);
        return hidden;
      });

    // 5. Files that are named after a character: saved builds, character memory, PoB2 builds and exported .build files
    s = s.replace(/((?:^|[\\/])(?:builds|build-memory|character-memory|memory)[\\/]+)(?!<BUILD_FILE>)[^:\r\n"',}\]]{1,300}?\.(?:json|xml|build|bak|tmp)(?![\p{L}\p{N}])/giu, (_m, p) => `${p}<BUILD_FILE>`);
    s = dropBuildFileNames(s);

    // 6. In-game chat lines and labelled identity fields
    s = s.replace(/(@(?:From|To)\s+)(?:<[^>\r\n]{1,16}>\s*)?[^\s:]{2,40}(?=\s*:)/gi, (_m, p) => `${p}${tag.name}`);
    s = s.replace(/@[^\s,:@]{2,40}(?=\s+(?:Hi|Hello|I would like to buy|I'd like to buy)\b)/gi, () => `@${tag.name}`);
    //    The game names the hideout of another player after its owner.
    s = s.replace(/(?<![\p{L}\p{N}_])([\p{L}\p{N}_]{2,40})(['\u2019]s\s+hideout)(?![\p{L}\p{N}])/giu, (all, owner, rest) => (
      HIDEOUT_OWNER_WORD_RE.test(owner) ? all : `${tag.name}${rest}`));
    s = s.replace(
      /(["']?(?:character|character[_-]?name|char[_-]?name|player[_-]?name|seller[_-]?name|username)["']\s*:\s*)(?:"[^"\r\n]*"|'[^'\r\n]*')/gi,
      (_m, p) => `${p}"${tag.name}"`
    );
    s = s.replace(
      /(\b(?:character[_-]?name|char[_-]?name|player[_-]?name|seller[_-]?name|username)\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|\[redacted[^\]\r\n]*\]|[^\r\n,}\]\s]+)/gi,
      (_m, p) => `${p}${tag.name}`
    );

    // 7. Names the caller knows, removed wherever they appear
    for (const [list, replacement] of [[toNameList(names, GENERIC_NAME_RE), tag.name], [toNameList(usernames, GENERIC_OS_USER_RE), '<USER>']]) {
      for (const name of list) s = replaceWholeName(s, name, replacement);
      for (const name of list) if (s.endsWith(CUT_MARK)) s = dropCutName(s, name, replacement);
    }
    return cutText(s, maxLength);
  }

  return { redactText, isSecretKey, isIdentityKey, isNestedIdentityKey, GENERIC_NAME_RE };
}));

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
  const GENERIC_OS_USER_RE = /^(?:user|users|admin|administrator|owner|default|defaultuser\d*|public|guest|home|root|system|runneradmin|runner)$/i;

  // PoB2's own files. Every other .xml or .build file is a build, and players name those after themselves.
  const PROGRAM_FILE_RE = /^(?:settings|manifest)\.xml$/i;

  const escapeRegExp = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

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

  /** Where the file name at the end of this text begins: after the last slash, the opening quote, or the last space. */
  function findFileNameStart(before, nextChar) {
    const slash = Math.max(before.lastIndexOf('/'), before.lastIndexOf('\\'));
    const afterSlash = before.slice(slash + 1);
    // "and/or my build.xml" has a slash too, but only a path has a drive, a server or a known folder before it.
    const isPath = slash >= 0 && !/[:*?"<>|]/.test(afterSlash)
      && (!/\s/.test(afterSlash) || /(?<![A-Za-z])[A-Za-z]:[\\/]|[\\/]{2}|(?:<USER>|\b(?:Exports|BuildPlanner|Builds))[\\/]/i.test(before.slice(0, slash + 1)));
    if (isPath) return slash + 1;
    const quote = /["'`]/.test(nextChar) ? before.lastIndexOf(nextChar) : -1;
    if (quote >= 0 && !/[\p{L}\p{N}]/u.test(before[quote - 1] || '')) return quote + 1;
    return before.length - before.match(/[^\s\\/:*?"'`<>|()[\]{},;=]*$/)[0].length;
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

  /**
   * Cleaning a text again changes nothing: a bug report is cleaned when its draft opens and once more when it is sent.
   * @param {unknown} raw
   * @param {{ names?: string[], usernames?: string[], style?: 'log'|'feedback' }} [options]
   *   names     – character / seller names known to the caller; removed anywhere in the text
   *   usernames – operating-system account names; removed anywhere in the text
   */
  function redactText(raw, { names = [], usernames = [], style = 'feedback' } = {}) {
    let s = String(raw == null ? '' : raw);
    if (!s) return s;
    if (s.length > MAX_INPUT_CHARS) s = `${s.slice(0, MAX_INPUT_CHARS)}...[truncated]`;
    const tag = TAGS[style] || TAGS.feedback;

    // 1. URLs first, so a secret inside a query string is dropped with the whole query:
    //    user:password@host, query strings, and profile/character paths that carry account + character names
    s = s.replace(/(https?:\/\/)[^@\s/]+@/gi, (_m, p) => `${p}${tag.secret}@`);
    s = s.replace(/((?:https?:\/\/|\b(?:poe\.ninja|pathofexile\.com)(?=\/))[^\s?#"'<>]{0,300}?\/(?:view-profile|profile|characters?|account)\/)(?:\[redacted[^\]\r\n]*\]|[^\s?#"'<>)\]}]+)/gi, (_m, p) => `${p}${tag.secret}`);
    s = s.replace(/(https?:\/\/[^\s?#]{1,2000})\?(?:\[redacted[^\]\r\n]*\]|[^\s"'\])}>]+)/gi, (_m, p) => `${p}?${tag.query}`);

    // 2. Credentials
    s = s.replace(/\b(?:sk-[a-zA-Z0-9_-]{12,}|xai-[a-zA-Z0-9_-]{12,}|ek_[a-zA-Z0-9_-]{12,}|gsk_[a-zA-Z0-9]{16,}|hf_[a-zA-Z0-9]{16,}|pplx-[a-zA-Z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|xox[abeoprs]-[A-Za-z0-9-]{10,})\b/g, tag.key);
    s = s.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, tag.token);
    s = s.replace(/((?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]{8,}/gi, (_m, p) => `${p}${tag.secret}`);
    s = s.replace(/(POESESSID["']?\s*[:=]\s*["']?)[^\s;,"']+/gi, (_m, p) => `${p}${tag.secret}`);
    s = s.replace(
      /((?:ownerToken|squadPassphrase|passphrase|password|passwd|pwd|api[_-]?key|client[_-]?secret|access[_-]?token|refresh[_-]?token|session[_-]?id|secret|token)["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|\[redacted[^\]\r\n]*\]|[^\r\n,}\]\s]+)/gi,
      (_m, p) => `${p}${tag.secret}`
    );

    // 3. Emails and GGG account handles (Name#1234), including non-Latin names
    s = s.replace(/(?<![\p{L}\p{N}_.+-])[\p{L}\p{N}_.+-]+@[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*\.[\p{L}]{2,}(?![\p{L}\p{N}_])/gu, () => tag.email);
    s = s.replace(/(?<![\p{L}\p{N}_])[\p{L}\p{N}_]{2,32}#\d{4,5}(?!\d)/gu, () => tag.account);

    // 4. Operating-system user folders, including usernames with spaces. An apostrophe belongs to the name when the
    //    path goes on after it (Mary O'Brien); otherwise it is the quote that ends the path.
    //    On a server any folder can be a person's (\\nas\homes\Mary), so such a path goes completely.
    s = s.replace(/([A-Za-z]:[\\/]+(?:Users|Documents and Settings)[\\/]+)(?:[^\\/:\r\n",}\]]+(?=[\\/])|[^\\/:\r\n"',}\]]+)/gi, (_m, p) => `${p}<USER>`);
    s = s.replace(/(?:\bfile:|(?<![\\/:]))[\\/]{2,}[^\\/\s:"'<>]+[\\/]+(?:[^:\r\n",}\]]*[\\/])?[^\\/:\r\n"',}\]]*/gi, () => '<NETWORK_PATH>');
    s = s.replace(/(\/Users\/|\/home\/)(?:[^/:\r\n",}\]]+(?=\/)|[^/:\r\n"',}\]]+)/g, (_m, p) => `${p}<USER>`);

    // 5. Files that are named after a character: saved builds, character memory, PoB2 builds and exported .build files
    s = s.replace(/((?:^|[\\/])(?:builds|build-memory|character-memory|memory)[\\/]+)(?!<BUILD_FILE>)[^:\r\n"',}\]]{1,300}?\.(?:json|xml|build|bak|tmp)(?![\p{L}\p{N}])/giu, (_m, p) => `${p}<BUILD_FILE>`);
    s = dropBuildFileNames(s);

    // 6. In-game chat lines and labelled identity fields
    s = s.replace(/(@(?:From|To)\s+)(?:<[^>\r\n]{1,16}>\s*)?[^\s:]{2,40}(?=\s*:)/gi, (_m, p) => `${p}${tag.name}`);
    s = s.replace(/@[^\s,:@]{2,40}(?=\s+(?:Hi|Hello|I would like to buy|I'd like to buy)\b)/gi, () => `@${tag.name}`);
    s = s.replace(
      /(["']?(?:character|character[_-]?name|char[_-]?name|player[_-]?name|seller[_-]?name|username)["']\s*:\s*)(?:"[^"\r\n]*"|'[^'\r\n]*')/gi,
      (_m, p) => `${p}"${tag.name}"`
    );
    s = s.replace(
      /(\b(?:character[_-]?name|char[_-]?name|player[_-]?name|seller[_-]?name|username)\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|\[redacted[^\]\r\n]*\]|[^\r\n,}\]\s]+)/gi,
      (_m, p) => `${p}${tag.name}`
    );

    // 7. Names the caller knows, removed wherever they appear
    for (const name of toNameList(names, GENERIC_NAME_RE)) s = replaceWholeName(s, name, tag.name);
    for (const user of toNameList(usernames, GENERIC_OS_USER_RE)) s = replaceWholeName(s, user, '<USER>');
    return s;
  }

  return { redactText, isSecretKey, isIdentityKey, isNestedIdentityKey, GENERIC_NAME_RE };
}));

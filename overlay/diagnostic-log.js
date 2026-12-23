const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_DIAGNOSTIC_EVENTS = 250;
const MAX_DETAIL_LEN = 320;
const MAX_BUNDLE_JSON_BYTES = 110_000;

const SECRET_KEY_RE =
  /(api[_-]?key|passphrase|password|secret|token|cookie|authorization|bearer|credential|poesessid|rawxml|raw_xml|clientsecret|client_secret|whisper|email|account|charactername|playername|charname|activechar|buildcard|notes|customurl|huburl|webhook|savedbuildpath|savedbuildfile|buildfile|buildsdir|pobfilepath|clientlogpath|installdir|customdir|filePath)/i;
const SAFE_METADATA_KEYS = new Set(['hasrawxml', 'rawxmllength']);

const ALLOWLISTED_CONFIG_KEYS = new Set([
  'onlyShowInPoe2',
  'autoStartWithPoe2',
  'tradeBrowser',
  'autoCloseTradePopup',
  'slimMode',
  'pobLabAutoMode',
  'autoClosePobAfterImport',
  'autoCheckUpdatesAndGuides',
  'autoPauseOnOpen',
  'skipPauseInTown',
  'pauseKey',
  'poe2WasdDetected',
  'priceCheckHotkeyCustomized',
  'voiceTldrEnabled',
  'activeDangerFilterId',
  'pobLastRunMs',
]);

function redactSecretStrings(raw) {
  let s = String(raw == null ? '' : raw);
  if (!s) return s;
  // Redact common provider API keys (OpenAI, Anthropic, xAI, Gemini, GitHub, ephemeral realtime keys)
  s = s.replace(/\b(sk-[a-zA-Z0-9_-]{12,}|xai-[a-zA-Z0-9_-]{12,}|ek_[a-zA-Z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9_]{20,})\b/g, '[REDACTED_KEY]');
  // Redact bare JWT tokens
  s = s.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]');
  // Redact Bearer / Authorization headers & PoE session cookies
  s = s.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]');
  s = s.replace(/(POESESSID\s*=\s*)[^\s;,"']+/gi, '$1[REDACTED]');
  // Redact emails & GGG account handles (Name#1234)
  s = s.replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, '[REDACTED_EMAIL]');
  s = s.replace(/\b[A-Za-z0-9_]{2,32}#\d{4}\b/g, '[REDACTED_ACCOUNT]');
  // Strip credentials/query strings from URLs
  s = s.replace(/(https?:\/\/)[^@\s/]+@/gi, '$1[REDACTED]@');
  s = s.replace(/(https?:\/\/[^\s?#]+)\?[^\s"'\])}>]+/gi, '$1?[REDACTED_QUERY]');
  // Redact inline key/value pairs (handles quoted multi-word passphrases and unquoted values cleanly)
  s = s.replace(
    /((?:ownerToken|squadPassphrase|passphrase|password|passwd|pwd|api[_-]?key|client[_-]?secret|access[_-]?token|refresh[_-]?token|secret|token)["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\r\n,}\]\s]+)/gi,
    '$1[REDACTED]'
  );
  // Anonymize ANY Windows / macOS / Linux username (including usernames with spaces!) inside file paths for privacy
  s = s.replace(/([A-Za-z]:[\\/]+Users[\\/]+)[^\\/:\r\n"',}\]]+/gi, '$1<USER>');
  s = s.replace(/(\/Users\/|\/home\/)[^/:\r\n"',}\]]+/g, '$1<USER>');
  // Redact character-identifying saved build filenames (e.g. builds/MyHero.json or Builds\MyHero.xml)
  s = s.replace(/((?:^|[\\/])builds[\\/])[^\\/:\r\n"',}\]]+\.(?:json|xml)/gi, '$1<BUILD_FILE>');
  try {
    const user = os.userInfo()?.username;
    if (user && user.length >= 2) {
      const escUser = user.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      s = s.replace(new RegExp(`([A-Za-z]:[\\\\/]+Users[\\\\/]+)${escUser}(?=[\\\\/]|$)`, 'gi'), '$1<USER>');
    }
  } catch {
    // ignore
  }
  return s;
}

function sanitizeValue(val, depth = 0, keyName = '') {
  if (val == null) return val;
  const kLow = keyName ? String(keyName).toLowerCase() : '';
  const isSafeTypedMeta =
    (kLow === 'hasrawxml' && typeof val === 'boolean') ||
    (kLow === 'rawxmllength' && typeof val === 'number' && Number.isFinite(val) && val >= 0);
  if (keyName && !isSafeTypedMeta && SECRET_KEY_RE.test(keyName)) {
    const hasContent = typeof val === 'string' ? val.trim().length > 0 : Boolean(val);
    return hasContent ? '[REDACTED:SET]' : '[REDACTED:EMPTY]';
  }
  if (typeof val === 'string') {
    const cleaned = redactSecretStrings(val);
    return cleaned.length > 800 ? `${cleaned.slice(0, 800)}...[truncated ${cleaned.length} chars]` : cleaned;
  }
  if (typeof val === 'number' || typeof val === 'boolean') return val;
  if (depth >= 5) return '[MAX_DEPTH]';
  if (Array.isArray(val)) {
    const capped = val.slice(0, 60).map((item) => sanitizeValue(item, depth + 1, ''));
    if (val.length > 60) capped.push(`...(+${val.length - 60} more items)`);
    return capped;
  }
  if (typeof val === 'object') {
    const out = {};
    const keys = Object.keys(val).slice(0, 80);
    for (const k of keys) {
      out[k] = sanitizeValue(val[k], depth + 1, k);
    }
    return out;
  }
  return redactSecretStrings(String(val));
}

function summarizeCharacterProgress(progressMap = {}) {
  const out = {};
  if (!progressMap || typeof progressMap !== 'object') return out;
  let idx = 0;
  for (const [, prog] of Object.entries(progressMap).slice(0, 12)) {
    if (!prog || typeof prog !== 'object') continue;
    idx += 1;
    const visited = Array.isArray(prog.visitedZones) ? prog.visitedZones : [];
    const rewards = Array.isArray(prog.checkedRewards) ? prog.checkedRewards : [];
    const verisium = Array.isArray(prog.checkedVerisium) ? prog.checkedVerisium : [];
    out[`character_${idx}`] = {
      visitedCount: visited.length,
      checkedRewardsCount: rewards.length,
      checkedVerisiumCount: verisium.length,
      questProgressOrder: typeof prog.questProgressOrder === 'number' ? prog.questProgressOrder : null,
      manualStepOrder: typeof prog.manualStepOrder === 'number' ? prog.manualStepOrder : null,
    };
  }
  return out;
}

function summarizeSavedBuild(build) {
  if (!build || typeof build !== 'object') return null;
  const skills = Array.isArray(build.skills) ? build.skills : [];
  const equippedList = Array.isArray(build.items)
    ? build.items
    : (build.equipped && typeof build.equipped === 'object' ? Object.entries(build.equipped).map(([slot, it]) => ({ slot, ...(it || {}) })) : []);
  return {
    hasCharacterName: Boolean(build.characterName || build.name),
    className: build.className ? redactSecretStrings(String(build.className)).slice(0, 48) : null,
    ascendancy: (build.ascendClassName || build.ascendancy) ? redactSecretStrings(String(build.ascendClassName || build.ascendancy)).slice(0, 48) : null,
    level: typeof build.level === 'number' ? build.level : null,
    source: build.source ? redactSecretStrings(String(build.source)).slice(0, 40) : null,
    updatedAt: (() => {
      const rawTs = build.importedAt || build.updatedAt;
      if (!rawTs || typeof rawTs !== 'string') return null;
      const ms = Date.parse(rawTs);
      return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
    })(),
    hasRawXml: Boolean(build.rawXml && String(build.rawXml).length > 50),
    rawXmlLength: build.rawXml ? String(build.rawXml).length : 0,
    mainSkill: (build.mainSkillName || build.mainSkill) ? redactSecretStrings(String(build.mainSkillName || build.mainSkill)).slice(0, 64) : null,
    selectedMainSkills: Array.isArray(build.selectedMainSkills)
      ? build.selectedMainSkills.slice(0, 8).map((s) => redactSecretStrings(String(s || '')).slice(0, 64))
      : [],
    passiveCount: Number(build.passiveNodeCount) || (Array.isArray(build.passiveNodes) ? build.passiveNodes.length : (Number(build.passiveCount) || 0)),
    stats: sanitizeValue(build.stats || {}, 1),
    skillGroupCount: skills.length,
    skills: skills.slice(0, 18).map((s) => ({
      index: Number(s?.index) || null,
      name: redactSecretStrings(String(s?.displayLabel || s?.activeSkill?.name || s?.mainSkill || s?.name || s?.label || '')).slice(0, 64),
      enabled: s?.enabled !== false,
      gemCount: Array.isArray(s?.gems) ? s.gems.length : ((s?.activeSkill ? 1 : 0) + (Array.isArray(s?.supports) ? s.supports.length : 0)),
      supports: Array.isArray(s?.supports)
        ? s.supports.slice(0, 8).map((sp) => redactSecretStrings(String(typeof sp === 'object' && sp ? (sp.name || sp.skillId || '') : (sp || ''))).slice(0, 48)).filter(Boolean)
        : [],
    })),
    equippedSlotCount: equippedList.length,
    equippedSlots: equippedList.slice(0, 20).map((it) => ({
      slot: redactSecretStrings(String(it?.slot || '')).slice(0, 32),
      rarity: redactSecretStrings(String(it?.rarity || '')).slice(0, 24),
      modCount: Array.isArray(it?.mods) ? it.mods.filter((m) => m && !/^<ModRange\b/i.test(String(m).trim())).length : 0,
    })),
  };
}

function sanitizeClientConfigForLog(cfg = {}) {
  const out = {};
  if (!cfg || typeof cfg !== 'object') return out;
  // Strict allowlist: never export free-text notes, buildCard, custom whisper templates, custom URLs, or personal file paths.
  for (const key of ALLOWLISTED_CONFIG_KEYS) {
    if (Object.prototype.hasOwnProperty.call(cfg, key)) {
      out[key] = sanitizeValue(cfg[key], 1, key);
    }
  }
  if (cfg.hotkeys && typeof cfg.hotkeys === 'object') {
    out.hotkeys = sanitizeValue(cfg.hotkeys, 1, 'hotkeys');
  }
  if (cfg.zoneGuideOptions && typeof cfg.zoneGuideOptions === 'object') {
    out.zoneGuideOptions = {
      enabled: Boolean(cfg.zoneGuideOptions.enabled),
      autoMinimizeInTown: Boolean(cfg.zoneGuideOptions.autoMinimizeInTown),
      showCampaignGuide: Boolean(cfg.zoneGuideOptions.showCampaignGuide),
      showRewardsAdvisor: Boolean(cfg.zoneGuideOptions.showRewardsAdvisor),
      showExitTips: Boolean(cfg.zoneGuideOptions.showExitTips),
      showBossTips: Boolean(cfg.zoneGuideOptions.showBossTips),
    };
  }
  if (cfg.whisperOptions && typeof cfg.whisperOptions === 'object') {
    out.whisperOptions = {
      enabled: cfg.whisperOptions.enabled !== false,
      tradeOnly: Boolean(cfg.whisperOptions.tradeOnly),
      replyCount: Array.isArray(cfg.whisperOptions.replies) ? cfg.whisperOptions.replies.length : 0,
    };
  }
  if (cfg.characterProgress && typeof cfg.characterProgress === 'object') {
    out.characterProgress = summarizeCharacterProgress(cfg.characterProgress);
  }
  out.hasCustomClientLogPath = Boolean(cfg.clientLogPath && String(cfg.clientLogPath).trim());
  out.hasBuildCard = Boolean(cfg.buildCard && String(cfg.buildCard).trim());
  out.savedRegexesCount = Array.isArray(cfg.savedRegexes) ? cfg.savedRegexes.length : 0;
  out.dangerFiltersCount = Array.isArray(cfg.dangerFilters) ? cfg.dangerFilters.length : 0;
  out.quickChatHotkeysCount = Array.isArray(cfg.quickChatHotkeys) ? cfg.quickChatHotkeys.length : 0;
  return out;
}

function sanitizeEventEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const entry = {
    ts: typeof raw.ts === 'string' ? raw.ts.slice(0, 32) : new Date().toISOString(),
    source: redactSecretStrings(String(raw.source || 'app')).slice(0, 24),
    action: redactSecretStrings(String(raw.action || 'event')).slice(0, 64),
  };
  if (raw.detail !== null && raw.detail !== undefined) {
    if (typeof raw.detail === 'string') {
      entry.detail = redactSecretStrings(raw.detail).slice(0, MAX_DETAIL_LEN);
    } else {
      entry.detail = sanitizeValue(raw.detail, 1);
    }
  }
  return entry;
}

function fitBundleToByteCap(bundle, maxBytes = MAX_BUNDLE_JSON_BYTES) {
  let text = JSON.stringify(bundle, null, 2);
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;

  const trimSteps = [80, 40, 20, 10, 0];
  for (const keep of trimSteps) {
    if (Array.isArray(bundle.recentActions) && bundle.recentActions.length > keep) {
      bundle.recentActions = bundle.recentActions.slice(-keep);
      bundle.truncatedNote = `Older actions trimmed to keep diagnostic bundle under ${Math.round(maxBytes / 1000)} KB.`;
      text = JSON.stringify(bundle, null, 2);
      if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
    }
  }

  // Still over cap? Trim bulky config/build subtrees cleanly while preserving valid JSON!
  if (bundle.savedConfig && typeof bundle.savedConfig === 'object') {
    delete bundle.savedConfig.characterProgress;
    delete bundle.savedConfig.verisiumProgress;
    delete bundle.savedConfig.verisiumProgressByScope;
    delete bundle.savedConfig.savedRegexes;
    bundle.truncatedNote = `Large config history trimmed to keep diagnostic bundle valid JSON under ${Math.round(maxBytes / 1000)} KB.`;
    text = JSON.stringify(bundle, null, 2);
    if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  }

  if (bundle.savedBuild && typeof bundle.savedBuild === 'object') {
    bundle.savedBuild.skills = [];
    bundle.savedBuild.equippedSlots = [];
    text = JSON.stringify(bundle, null, 2);
    if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  }

  // Final compact serialization fallback (still 100% valid JSON!)
  text = JSON.stringify(bundle);
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;

  return JSON.stringify({
    schemaVersion: bundle.schemaVersion || 1,
    generatedAt: bundle.generatedAt || new Date().toISOString(),
    app: bundle.app || {},
    truncatedNote: 'Diagnostic bundle exceeded hard byte cap; minimal summary emitted.',
  });
}

function sanitizeRuntimeForLog(runtime = {}) {
  if (!runtime || typeof runtime !== 'object') return {};
  const pobSt = runtime.pobStatus && typeof runtime.pobStatus === 'object' ? runtime.pobStatus : null;
  const engSt = runtime.pobEngineStatus && typeof runtime.pobEngineStatus === 'object' ? runtime.pobEngineStatus : null;
  return {
    currentZone: runtime.currentZone ? redactSecretStrings(String(runtime.currentZone)).slice(0, 120) : null,
    clientLogFound: Boolean(runtime.clientLogFound),
    poe2Running: Boolean(runtime.poe2Running),
    poe2Focused: Boolean(runtime.poe2Focused),
    usingNativeHelper: Boolean(runtime.usingNativeHelper),
    pobStatus: pobSt ? {
      installed: Boolean(pobSt.installed),
      authenticated: Boolean(pobSt.authenticated),
      hasSavedBuild: Boolean(pobSt.hasSavedBuild || pobSt.savedBuild),
      stateCode: pobSt.stateCode ? String(pobSt.stateCode) : null,
      version: pobSt.version ? String(pobSt.version) : null,
    } : null,
    pobEngineStatus: engSt ? {
      available: Boolean(engSt.available),
      version: engSt.version ? String(engSt.version) : null,
      reason: engSt.reason ? redactSecretStrings(String(engSt.reason)).slice(0, 200) : null,
    } : null,
  };
}

function sanitizeRendererStateForLog(rendererState = {}) {
  if (!rendererState || typeof rendererState !== 'object') return {};
  const allowed = {};
  const safeKeys = ['activeTab', 'guideSubTab', 'modalOpen', 'hudEditMode', 'currentZone', 'league', 'aiMode', 'aiProvider', 'pobLabLoaded', 'shopperLoaded', 'hasBuild'];
  for (const k of safeKeys) {
    if (rendererState[k] !== undefined) {
      allowed[k] = sanitizeValue(rendererState[k], 1, k);
    }
  }
  return allowed;
}

class DiagnosticLogRecorder {
  constructor({ persistPath = null, maxEvents = MAX_DIAGNOSTIC_EVENTS } = {}) {
    this.persistPath = persistPath;
    this.maxEvents = maxEvents;
    this.events = [];
    this.startedAt = new Date().toISOString();
    this._saveTimer = null;
    this._loadPersisted();
  }

  _loadPersisted() {
    if (!this.persistPath || !fs.existsSync(this.persistPath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.persistPath, 'utf8'));
      if (Array.isArray(parsed?.events)) {
        this.events = parsed.events
          .slice(-this.maxEvents)
          .map(sanitizeEventEntry)
          .filter(Boolean);
      }
    } catch {
      this.events = [];
    }
  }

  _schedulePersist() {
    if (!this.persistPath || this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this.flush();
    }, 8000);
    if (typeof this._saveTimer.unref === 'function') this._saveTimer.unref();
  }

  flush() {
    if (!this.persistPath) return;
    try {
      fs.mkdirSync(path.dirname(this.persistPath), { recursive: true });
      const tmp = `${this.persistPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ updatedAt: new Date().toISOString(), events: this.events.slice(-this.maxEvents) }, null, 2), 'utf8');
      fs.renameSync(tmp, this.persistPath);
    } catch {
      // ignore disk errors
    }
  }

  record(source, action, detail = null) {
    const entry = sanitizeEventEntry({
      ts: new Date().toISOString(),
      source,
      action,
      detail,
    });
    if (!entry) return null;
    this.events.push(entry);
    if (this.events.length > this.maxEvents) {
      this.events = this.events.slice(-this.maxEvents);
    }
    this._schedulePersist();
    return entry;
  }

  getEvents(limit = MAX_DIAGNOSTIC_EVENTS) {
    const cap = Math.max(1, Math.min(this.maxEvents, Number(limit) || this.maxEvents));
    return this.events.slice(-cap);
  }

  buildBundle({
    appVersion = 'unknown',
    edition = 'unknown',
    packaged = false,
    clientConfig = {},
    runtime = {},
    savedBuild = null,
    rendererState = {},
  } = {}) {
    const bundle = {
      schemaVersion: 2,
      requiresUserReview: true,
      privacyNote: 'Review this sanitized diagnostic summary before posting publicly and remove anything you do not wish to share.',
      generatedAt: new Date().toISOString(),
      sessionStartedAt: this.startedAt,
      app: {
        version: String(appVersion || 'unknown'),
        edition: String(edition || 'unknown'),
        packaged: Boolean(packaged),
        platform: process.platform,
        arch: process.arch,
        osRelease: os.release(),
        electron: process.versions?.electron || null,
        node: process.versions?.node || null,
        uptimeSec: Math.round(process.uptime()),
      },
      runtime: sanitizeRuntimeForLog(runtime || {}),
      savedConfig: sanitizeClientConfigForLog(clientConfig || {}),
      savedBuild: summarizeSavedBuild(savedBuild),
      rendererState: sanitizeRendererStateForLog(rendererState || {}),
      recentActions: this.getEvents(200),
    };

    const text = fitBundleToByteCap(bundle, MAX_BUNDLE_JSON_BYTES);

    return {
      bundle: JSON.parse(text),
      text,
      byteLength: Buffer.byteLength(text, 'utf8'),
      eventCount: Array.isArray(bundle.recentActions) ? bundle.recentActions.length : 0,
    };
  }
}

module.exports = {
  DiagnosticLogRecorder,
  redactSecretStrings,
  sanitizeValue,
  sanitizeClientConfigForLog,
  summarizeSavedBuild,
  fitBundleToByteCap,
  MAX_DIAGNOSTIC_EVENTS,
  MAX_BUNDLE_JSON_BYTES,
};

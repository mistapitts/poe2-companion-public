const fs = require('fs');
const os = require('os');
const path = require('path');
const { redactText, isSecretKey, isIdentityKey, isNestedIdentityKey } = require('../hub/privacy-sanitizer');

const MAX_DIAGNOSTIC_EVENTS = 250;
const MAX_DETAIL_LEN = 320;
const MAX_VALUE_LEN = 800;
const MAX_BUNDLE_JSON_BYTES = 110_000;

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

const OS_USERNAMES = (() => {
  try {
    return [os.userInfo().username];
  } catch {
    return [];
  }
})();

/** `names` are the character names this PC knows about; they are removed wherever they appear. */
function redactSecretStrings(raw, names = [], maxLength = Infinity) {
  let home;
  try { home = os.homedir(); } catch { /* the generic path filters still apply */ }
  return redactText(raw, { names, usernames: OS_USERNAMES, homePaths: home ? [home] : [], style: 'log', maxLength });
}

function sanitizeValue(val, depth = 0, keyName = '', { names = [], identity = false } = {}) {
  if (val == null) return val;
  const kLow = keyName ? String(keyName).toLowerCase() : '';
  const isSafeTypedMeta =
    (kLow === 'hasrawxml' && typeof val === 'boolean') ||
    (kLow === 'rawxmllength' && typeof val === 'number' && Number.isFinite(val) && val >= 0);
  const hidesText = typeof val === 'string' && (isIdentityKey(keyName) || (identity && (!keyName || isNestedIdentityKey(keyName))));
  if (hidesText || (keyName && !isSafeTypedMeta && isSecretKey(keyName))) {
    const hasContent = typeof val === 'string' ? val.trim().length > 0 : Boolean(val);
    return hasContent ? '[REDACTED:SET]' : '[REDACTED:EMPTY]';
  }
  if (typeof val === 'string') return redactSecretStrings(val, names, MAX_VALUE_LEN);
  if (typeof val === 'number' || typeof val === 'boolean') return val;
  if (depth >= 5) return '[MAX_DEPTH]';
  // `character: { name, level }` and `characters: ['A', 'B']` keep their shape but lose the names.
  const inner = { names, identity: isIdentityKey(keyName) || (identity && Array.isArray(val)) };
  if (Array.isArray(val)) {
    const capped = val.slice(0, 60).map((item) => sanitizeValue(item, depth + 1, '', inner));
    if (val.length > 60) capped.push(`...(+${val.length - 60} more items)`);
    return capped;
  }
  if (typeof val === 'object') {
    const out = {};
    const keys = Object.keys(val).slice(0, 80);
    for (const k of keys) {
      out[redactSecretStrings(k, names)] = sanitizeValue(val[k], depth + 1, k, inner);
    }
    return out;
  }
  return redactSecretStrings(String(val), names);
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

function summarizeSavedBuild(build, names = []) {
  if (!build || typeof build !== 'object') return null;
  const clean = (value, max) => redactSecretStrings(value || '', names, max);
  const skills = Array.isArray(build.skills) ? build.skills : [];
  const equippedList = Array.isArray(build.items)
    ? build.items
    : (build.equipped && typeof build.equipped === 'object' ? Object.entries(build.equipped).map(([slot, it]) => ({ slot, ...(it || {}) })) : []);
  return {
    hasCharacterName: Boolean(build.characterName || build.name),
    className: build.className ? clean(build.className, 48) : null,
    ascendancy: (build.ascendClassName || build.ascendancy) ? clean(build.ascendClassName || build.ascendancy, 48) : null,
    level: typeof build.level === 'number' ? build.level : null,
    source: build.source ? clean(build.source, 40) : null,
    updatedAt: (() => {
      const rawTs = build.importedAt || build.updatedAt;
      if (!rawTs || typeof rawTs !== 'string') return null;
      const ms = Date.parse(rawTs);
      return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
    })(),
    hasRawXml: Boolean(build.rawXml && String(build.rawXml).length > 50),
    rawXmlLength: build.rawXml ? String(build.rawXml).length : 0,
    mainSkill: (build.mainSkillName || build.mainSkill) ? clean(build.mainSkillName || build.mainSkill, 64) : null,
    selectedMainSkills: Array.isArray(build.selectedMainSkills)
      ? build.selectedMainSkills.slice(0, 8).map((s) => clean(s, 64))
      : [],
    passiveCount: Number(build.passiveNodeCount) || (Array.isArray(build.passiveNodes) ? build.passiveNodes.length : (Number(build.passiveCount) || 0)),
    stats: sanitizeValue(build.stats || {}, 1, '', { names }),
    skillGroupCount: skills.length,
    skills: skills.slice(0, 18).map((s) => ({
      index: Number(s?.index) || null,
      name: clean(s?.displayLabel || s?.activeSkill?.name || s?.mainSkill || s?.name || s?.label, 64),
      enabled: s?.enabled !== false,
      gemCount: Array.isArray(s?.gems) ? s.gems.length : ((s?.activeSkill ? 1 : 0) + (Array.isArray(s?.supports) ? s.supports.length : 0)),
      supports: Array.isArray(s?.supports)
        ? s.supports.slice(0, 8).map((sp) => clean(typeof sp === 'object' && sp ? (sp.name || sp.skillId) : sp, 48)).filter(Boolean)
        : [],
    })),
    equippedSlotCount: equippedList.length,
    equippedSlots: equippedList.slice(0, 20).map((it) => ({
      slot: clean(it?.slot, 32),
      rarity: clean(it?.rarity, 24),
      modCount: Array.isArray(it?.mods) ? it.mods.filter((m) => m && !/^<ModRange\b/i.test(String(m).trim())).length : 0,
    })),
  };
}

function sanitizeClientConfigForLog(cfg = {}, names = []) {
  const out = {};
  if (!cfg || typeof cfg !== 'object') return out;
  // Strict allowlist: never export free-text notes, buildCard, custom whisper templates, custom URLs, or personal file paths.
  for (const key of ALLOWLISTED_CONFIG_KEYS) {
    if (Object.prototype.hasOwnProperty.call(cfg, key)) {
      out[key] = sanitizeValue(cfg[key], 1, key, { names });
    }
  }
  if (cfg.hotkeys && typeof cfg.hotkeys === 'object') {
    out.hotkeys = sanitizeValue(cfg.hotkeys, 1, 'hotkeys', { names });
  }
  if (cfg.zoneGuideOptions && typeof cfg.zoneGuideOptions === 'object') {
    out.zoneGuideOptions = {
      enabled: Boolean(cfg.zoneGuideOptions.enabled),
      autoMinimizeInTown: Boolean(cfg.zoneGuideOptions.autoMinimizeInTown),
      townMinimized: cfg.zoneGuideOptions.townMinimized !== undefined ? Boolean(cfg.zoneGuideOptions.townMinimized) : undefined,
      zoneMinimized: cfg.zoneGuideOptions.zoneMinimized !== undefined ? Boolean(cfg.zoneGuideOptions.zoneMinimized) : undefined,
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
  // The fields changed name in older saves. Count both, but do not export custom regex text.
  if (cfg.savedRegexes?.some?.(r => typeof (r?.regex || r?.pattern) === 'string')) {
    out.savedRegexPatternsCount = cfg.savedRegexes.filter(r => typeof (r?.regex || r?.pattern) === 'string' && (r.regex || r.pattern).trim()).length;
  }
  out.dangerFiltersCount = Array.isArray(cfg.dangerFilters) ? cfg.dangerFilters.length : 0;
  out.quickChatHotkeysCount = Array.isArray(cfg.quickChatHotkeys) ? cfg.quickChatHotkeys.length : 0;
  return out;
}

function sanitizeEventEntry(raw, names = []) {
  if (!raw || typeof raw !== 'object') return null;
  const entry = {
    ts: typeof raw.ts === 'string' ? raw.ts.slice(0, 32) : new Date().toISOString(),
    source: redactSecretStrings(raw.source || 'app', names, 24),
    action: redactSecretStrings(raw.action || 'event', names, 64),
  };
  if (raw.detail !== null && raw.detail !== undefined) {
    if (typeof raw.detail === 'string') {
      entry.detail = redactSecretStrings(raw.detail, names, MAX_DETAIL_LEN);
    } else {
      entry.detail = sanitizeValue(raw.detail, 1, '', { names });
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

function sanitizeRuntimeForLog(runtime = {}, names = [], isCharacterKnown = false) {
  if (!runtime || typeof runtime !== 'object') return {};
  const pobSt = runtime.pobStatus && typeof runtime.pobStatus === 'object' ? runtime.pobStatus : null;
  const engSt = runtime.pobEngineStatus && typeof runtime.pobEngineStatus === 'object' ? runtime.pobEngineStatus : null;
  return {
    currentZone: runtime.currentZone ? redactSecretStrings(runtime.currentZone, names, 120) : null,
    clientLogFound: Boolean(runtime.clientLogFound),
    poe2Running: Boolean(runtime.poe2Running),
    poe2Focused: Boolean(runtime.poe2Focused),
    usingNativeHelper: Boolean(runtime.usingNativeHelper),
    pobStatus: pobSt ? {
      installed: Boolean(pobSt.installed),
      authenticated: Boolean(pobSt.authenticated),
      hasSavedBuild: Array.isArray(pobSt.savedBuilds) && pobSt.savedBuilds.length > 0,
      savedBuildCount: Array.isArray(pobSt.savedBuilds) ? pobSt.savedBuilds.length : 0,
      // Without a known character the app offers any saved build, which says nothing about the current one.
      hasBuildForCurrentCharacter: isCharacterKnown && Boolean(pobSt.hasCurrentChar),
      stateCode: pobSt.stateCode ? String(pobSt.stateCode) : null,
    } : null,
    pobEngineStatus: engSt ? {
      available: Boolean(engSt.available),
      version: engSt.pobVersion ? String(engSt.pobVersion) : null,
      reason: engSt.reason ? redactSecretStrings(engSt.reason, names, 200) : null,
    } : null,
  };
}

function sanitizeRendererStateForLog(rendererState = {}, names = []) {
  if (!rendererState || typeof rendererState !== 'object') return {};
  const allowed = {};
  const safeKeys = ['activeTab', 'guideSubTab', 'modalOpen', 'hudEditMode', 'currentZone', 'league', 'aiMode', 'aiProvider', 'pobLabLoaded', 'shopperLoaded', 'hasBuild'];
  for (const k of safeKeys) {
    if (rendererState[k] !== undefined) {
      allowed[k] = sanitizeValue(rendererState[k], 1, k, { names });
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
          .map((event) => sanitizeEventEntry(event))
          .filter(Boolean);
        // An older app version may have written character names here; write the cleaned list back.
        if (JSON.stringify(this.events) !== JSON.stringify(parsed.events)) this._schedulePersist();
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
    knownNames = [],
  } = {}) {
    const names = [...(Array.isArray(knownNames) ? knownNames : []), savedBuild?.characterName, rendererState?.characterName].filter(Boolean);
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
      runtime: sanitizeRuntimeForLog(runtime || {}, names, Boolean(clientConfig?.autoCharacter?.name || rendererState?.characterName)),
      savedConfig: sanitizeClientConfigForLog(clientConfig || {}, names),
      savedBuild: summarizeSavedBuild(savedBuild, names),
      rendererState: sanitizeRendererStateForLog(rendererState || {}, names),
      recentActions: this.getEvents(200).map((event) => sanitizeEventEntry(event, names)),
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

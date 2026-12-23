const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { isDeepStrictEqual } = require('node:util');
const { app, BrowserWindow, clipboard, shell, ipcMain } = require('electron');
const {
  looksLikePobCode, resolvePobInputToXml, parsePobXml, extractPobQuestRewards, analyzeBuild,
  hashCharacterName, isUnnamedCharacterLabel, unnamedCharacterLabel,
} = require('../hub/pob-parser');
const { normalizeCharacterMemory, applyCoreProfilePatch, upsertFeatureAnswer } = require('../hub/coach-memory');
const { findPobInstallDir, isValidPob2Dir, invalidatePobDiscoveryCache } = require('./pob-engine');
const { createClipboardIo } = require('./clipboard-io');

const clipboardIo = createClipboardIo({ clipboard });

const POB_LATEST_INSTALLER_URL =
  'https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/releases/latest/download/PathOfBuildingCommunity-PoE2-Setup.exe';

function getPobExeCandidates() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const dirs = [
    path.join(appData, 'Path of Building Community (PoE2)'),
    path.join(localAppData, 'Programs', 'Path of Building Community (PoE2)'),
    path.join(localAppData, 'Path of Building Community (PoE2)'),
    path.join('C:', 'Program Files', 'Path of Building Community (PoE2)'),
    path.join('C:', 'Program Files (x86)', 'Path of Building Community (PoE2)'),
  ];
  const out = [];
  for (const d of dirs) {
    if (isValidPob2Dir(d)) {
      out.push(path.join(d, 'Path of Building-PoE2.exe'));
      out.push(path.join(d, 'Path of Building.exe'));
    }
  }
  return out;
}

function getPobDocsDirs() {
  const dirs = [];
  try {
    if (app && typeof app.getPath === 'function') {
      const electronDocs = app.getPath('documents');
      if (electronDocs) dirs.push(path.join(electronDocs, 'Path of Building (PoE2)'));
    }
  } catch {
    // ignore outside Electron app context (e.g. unit tests)
  }
  const oneDrive = process.env.OneDrive || process.env.OneDriveConsumer || process.env.OneDriveCommercial || '';
  if (oneDrive) {
    dirs.push(path.join(oneDrive, 'Documents', 'Path of Building (PoE2)'));
  }
  dirs.push(path.join(os.homedir(), 'OneDrive', 'Documents', 'Path of Building (PoE2)'));
  dirs.push(path.join(os.homedir(), 'Documents', 'Path of Building (PoE2)'));
  return Array.from(new Set(dirs.map((d) => path.resolve(d))));
}

function getPobDocsDir() {
  const candidates = getPobDocsDirs();
  for (const d of candidates) {
    try {
      if (fs.existsSync(path.join(d, 'Settings.xml')) || fs.existsSync(d)) return d;
    } catch {
      // ignore
    }
  }
  return candidates[0];
}

function decodeBasicXmlEntities(str = '') {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function getPobSettingsCandidates(customDir = '') {
  const out = [];
  const cleanCustom = String(customDir || '').trim();
  if (cleanCustom) out.push(path.join(cleanCustom, 'Settings.xml'));
  const detectedDir = findPobInstallDir(cleanCustom);
  if (detectedDir) out.push(path.join(detectedDir, 'Settings.xml'));
  for (const docDir of getPobDocsDirs()) {
    out.push(path.join(docDir, 'Settings.xml'));
  }
  return Array.from(new Set(out));
}

function getPobBuildsDir(customDir = '') {
  for (const settingsFile of getPobSettingsCandidates(customDir)) {
    if (!fs.existsSync(settingsFile)) continue;
    try {
      const raw = fs.readFileSync(settingsFile, 'utf8');
      const m = raw.match(/\bbuildPath\s*=\s*"([^"]+)"/i);
      if (m && m[1]) {
        const customBuilds = decodeBasicXmlEntities(m[1]).trim();
        if (customBuilds && fs.existsSync(customBuilds)) return path.resolve(customBuilds);
      }
    } catch {
      // fall through
    }
  }
  const cleanCustom = String(customDir || '').trim();
  if (cleanCustom && fs.existsSync(path.join(cleanCustom, 'Builds'))) {
    return path.join(cleanCustom, 'Builds');
  }
  return path.join(getPobDocsDir(), 'Builds');
}

function findPobExecutable(customDir = '') {
  const candidates = [];
  if (customDir && isValidPob2Dir(String(customDir).trim())) {
    const clean = String(customDir).trim();
    candidates.push(path.join(clean, 'Path of Building-PoE2.exe'));
    candidates.push(path.join(clean, 'Path of Building.exe'));
  }
  const detectedDir = findPobInstallDir(customDir);
  if (detectedDir && isValidPob2Dir(detectedDir)) {
    candidates.push(path.join(detectedDir, 'Path of Building-PoE2.exe'));
    candidates.push(path.join(detectedDir, 'Path of Building.exe'));
  }
  candidates.push(...getPobExeCandidates());
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {
      // ignore
    }
  }
  return null;
}

/**
 * Checks ONLY whether PoB2 has a saved PoE OAuth login (boolean presence).
 * Scans portable install dir, custom dir, Electron Windows Shell Documents (OneDrive-aware!),
 * and default Documents. Never reads, stores, or transmits any token values.
 */
function isPobAuthenticated(customDir = '') {
  const candidates = getPobSettingsCandidates(customDir);
  for (const settingsFile of candidates) {
    if (!fs.existsSync(settingsFile)) continue;
    try {
      const raw = fs.readFileSync(settingsFile, 'utf8');
      const accountsBlock =
        raw.match(/<Accounts\b[^>]*>[\s\S]*?<\/Accounts>/i) ||
        raw.match(/<Accounts\b[^>]*\/>/i) ||
        raw.match(/<Accounts\b[^>]*>/i);
      if (!accountsBlock) continue;
      const blk = accountsBlock[0];
      // Refresh token lets PoB2 silently refresh OAuth without signing in again
      if (/\blastRefreshToken\s*=\s*"[^"]{10,}"/i.test(blk)) return true;
      // Access token (verify tokenExpiry isn't clearly expired when present)
      if (/\blastToken\s*=\s*"[^"]{10,}"/i.test(blk)) {
        const expMatch = blk.match(/\btokenExpiry\s*=\s*"(\d+)"/i);
        if (!expMatch) return true;
        const expSec = Number(expMatch[1]);
        if (!Number.isFinite(expSec) || expSec <= 0 || expSec > Math.floor(Date.now() / 1000) - 60) {
          return true;
        }
      }
      if (/\bsessionID\s*=\s*"[^"]{10,}"/i.test(blk)) return true;
    } catch {
      // try next candidate
    }
  }
  return false;
}

function safeFileSlug(name = '') {
  return String(name || 'exile')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48) || 'exile';
}

const WINDOWS_DEVICE_NAME_RE = /^(?:con|prn|aux|nul|com\d|lpt\d)$/i;

function sameCharacter(a, b) {
  return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
}

/**
 * File name (without extension) that belongs to exactly one character. A name that survives slugging
 * unchanged is used as is; any other name adds a hash of the full name, because "Hero" and "Hero_",
 * or two names in the same non-Latin script, slug to the same text. "~" never occurs in a slug, so
 * the two forms cannot meet either.
 */
function characterFileStem(name = '') {
  const clean = String(name || '').trim();
  const slug = safeFileSlug(clean);
  if (slug === clean && !WINDOWS_DEVICE_NAME_RE.test(slug)) return slug;
  const hash = crypto.createHash('sha256').update(clean.normalize('NFC').toLowerCase()).digest('hex').slice(0, 12);
  return `${slug}~${hash}`;
}

function savedBuildOwner(build) {
  return String(build?.characterName || '').trim() || `${build?.className || 'exile'}_${build?.level || 1}`;
}

// What PoB2 would keep as the hash of this build's character, or '' while nobody knows which one it is.
function characterHashOf({ characterName, pobCharacterHash = '' }) {
  return isUnnamedCharacterLabel(characterName) ? pobCharacterHash : hashCharacterName(characterName);
}

// A character never changes class and never loses levels.
function isClearlyAnotherCharacter(build, saved) {
  const otherClass = build.className !== saved.className && ![build.className, saved.className].some((name) => !name || name === 'Exile');
  return otherClass || Number(build.level) < Number(saved.level);
}

function readJsonFile(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function quickSkillKey(skill) {
  return String(skill?.activeSkill?.name || skill?.label || '').trim().toLowerCase();
}

/**
 * Re-reading the PoB2 XML knows nothing about the player's note-only quick edits, so put them back on
 * top of the parsed build. A note for a skill group the XML does contain keeps that group's real
 * index; only a skill the XML lacks stays a note that calculations must skip.
 */
function applyPendingQuickEdits(parsed, { gear = {}, skills = [] } = {}) {
  const notes = new Map();
  for (const skill of skills) {
    const name = quickSkillKey(skill);
    if (!name) continue;
    notes.set(`${name}|${String(skill?.slot || '').trim().toLowerCase()}`, { ...skill, pendingNoteOnly: true, index: null });
  }
  const pendingSkills = [...notes.values()];
  const merged = Array.isArray(parsed.skills) ? [...parsed.skills] : [];
  const claimed = new Set();
  const unmatched = [];
  for (const note of pendingSkills) {
    const name = quickSkillKey(note);
    const slot = String(note.slot || '').trim().toLowerCase();
    const findGroup = (needSlot) => merged.findIndex((group, i) => (
      !claimed.has(i) &&
      String(group?.activeSkill?.name || '').trim().toLowerCase() === name &&
      (!needSlot || String(group?.slot || '').trim().toLowerCase() === slot)
    ));
    let at = findGroup(Boolean(slot));
    if (at < 0 && slot) at = findGroup(false);
    if (at < 0) {
      unmatched.push(note);
      continue;
    }
    claimed.add(at);
    const { pendingNoteOnly, pendingId, ...edited } = note;
    merged[at] = { ...merged[at], ...edited, index: merged[at].index, slot: merged[at].slot };
  }
  const hasPending = Object.keys(gear).length > 0 || pendingSkills.length > 0;
  return {
    equipped: { ...(parsed.equipped || {}), ...gear },
    skills: [...unmatched, ...merged],
    pendingQuickEdits: hasPending ? { gear, skills: pendingSkills } : null,
  };
}

/**
 * Quick gear edits recorded on a saved build. Versions before the edit log existed wrote the pasted
 * item straight into its slot with the item name doubling as the base type, so an item like that which
 * the XML does not have in the same slot is one of those edits.
 */
function pendingQuickGear(saved, parsed) {
  if (saved.pendingQuickEdits) return { ...(saved.pendingQuickEdits.gear || {}) };
  const gear = {};
  for (const [slot, item] of Object.entries(saved.equipped || {})) {
    const xmlItem = parsed.equipped?.[slot];
    if (item?.name && item.name === item.baseType && xmlItem && xmlItem.name !== item.name) gear[slot] = item;
  }
  return gear;
}

function buildGuideSteps({ needsAuth }) {
  const steps = [
    {
      id: 'open-import',
      shortTitle: 'Click Import/Export Build',
      instruction: 'Click <strong>Import/Export Build</strong> in the top-left of Path of Building.',
      pointer: {
        x: 152,
        y: 56,
        arrow: '⬅',
        label: 'Click Import/Export Build',
        subLabel: 'Click "Next Step" below when done',
      },
    },
  ];
  if (needsAuth) {
    steps.push({
      id: 'authorize',
      shortTitle: 'Authorize with Path of Exile',
      instruction: 'Click <strong>Authorize with Path of Exile</strong> — your browser will open to sign in/approve. This guide advances automatically once connected!',
      pointer: {
        x: 560,
        y: 108,
        arrow: '⬅',
        label: 'Click Authorize with Path of Exile',
        subLabel: 'Auto-advances on login — or click "Next Step" below when done',
      },
    });
  }
  steps.push(
    {
      id: 'import-char',
      shortTitle: 'Pick Character & Import Both',
      instruction: 'Click <strong>Start</strong> (if it appears), choose your character (and League if needed), leave the 3 Delete boxes checked, then click <strong>Passive Tree and Jewels</strong> followed by <strong>Items and Skills</strong>.',
      pointer: {
        x: 910,
        y: 192,
        arrow: '⬅',
        label: 'Start (if shown) → Passive Tree & Items/Skills',
        subLabel: 'Click "Next Step" below when done',
      },
    },
    {
      id: 'generate-copy',
      shortTitle: 'Click Generate → Copy',
      instruction: 'In <strong>Build Sharing</strong> right below, click <strong>Generate</strong> and then <strong>Copy</strong> — PoE2 Companion catches it automatically (or click <strong>Import Copied Build</strong> below)!',
      pointer: {
        x: 975,
        y: 295,
        arrow: '⬅',
        label: 'Click Generate, then Copy!',
        subLabel: 'Auto-catches Copy — or click "Import Copied Build" below when done',
      },
    }
  );
  return steps;
}

function goalStateMatches(memory, snapshot) {
  return snapshot !== null && typeof snapshot === 'object' &&
    isDeepStrictEqual(memory.coreProfile, snapshot.coreProfile) &&
    isDeepStrictEqual(memory.playstyle, snapshot.playstyle) &&
    isDeepStrictEqual(memory.decisions, snapshot.decisions);
}

class Pob2Bridge {
  constructor({ userDataDir, winInput, onBuildImported, onInstallProgress, shouldAutoClosePob }) {
    this.buildsDir = path.join(userDataDir, 'builds');
    fs.mkdirSync(this.buildsDir, { recursive: true });
    this._returnSharedFilesToOwners();
    this.winInput = winInput;
    this.onBuildImported = onBuildImported;
    this.onInstallProgress = onInstallProgress;
    this.shouldAutoClosePob = typeof shouldAutoClosePob === 'function' ? shouldAutoClosePob : (() => false);

    this.guideWindow = null;
    this.sessionActive = false;
    this.launchedPobPid = null;
    this.steps = [];
    this.stepIndex = 0;
    this.completed = false;
    this.completedMessage = '';
    this.statusMessage = '';
    this.statusTone = '';
    this.importedName = '';
    this.lastClipboardSnapshot = '';
    this.lastClipSeq = null;
    this.importInFlight = false;
    this.sessionGen = 0;
    this.knownBuildFileMtimes = new Map();
    this.trackTimer = null;
    this.watchTimer = null;
    this.installTimer = null;
    this.lastBoundsKey = '';
    this.currentCharacterHint = '';
    this.customDir = '';

    this._registerGuideIpc();
  }

  setCustomDir(dir = '') {
    this.customDir = String(dir || '').trim();
  }

  _characterFile(name, ext) {
    return path.join(this.buildsDir, characterFileStem(name) + ext);
  }

  /**
   * Older versions gave similar character names one shared file. Move every such file to the name that
   * belongs to the character recorded inside it, so nobody else's save can land on top of it.
   */
  _returnSharedFilesToOwners() {
    const mtime = (file) => fs.statSync(file).mtimeMs;
    for (const file of fs.readdirSync(this.buildsDir)) {
      const ext = ['.memory.json', '.json'].find((suffix) => file.endsWith(suffix));
      if (!ext) continue;
      const from = path.join(this.buildsDir, file);
      const saved = readJsonFile(from);
      if (!saved?.characterName) continue;
      const own = this._characterFile(saved.characterName, ext);
      if (own.toLowerCase() === from.toLowerCase()) continue;
      try {
        const occupant = readJsonFile(own);
        if (occupant && !sameCharacter(occupant.characterName, saved.characterName)) continue;
        // Two files for one character: the newer one is current, the older one stays as a backup.
        if (occupant && mtime(own) >= mtime(from)) {
          fs.renameSync(from, `${from}.bak`);
        } else {
          if (occupant) fs.renameSync(own, `${own}.bak`);
          fs.renameSync(from, own);
        }
      } catch {
        // A locked file is left in place and retried on the next launch.
      }
    }
  }

  _registerGuideIpc() {
    if (!ipcMain) return;
    ipcMain.on('pob-guide:hover-passthrough', (_e, allowClick) => {
      if (!this.guideWindow || this.guideWindow.isDestroyed()) return;
      this.guideWindow.setIgnoreMouseEvents(!allowClick, { forward: true });
    });
    ipcMain.on('pob-guide:next-step', () => {
      if (!this.sessionActive || this.completed) return;
      if (this.stepIndex >= this.steps.length - 1) {
        // On final step, force-read clipboard (ignoring baseline snapshot!) & check saved Builds/ folder!
        this.importFromClipboardNow({ manualTrigger: true }).catch(() => {});
        return;
      }
      this.stepIndex = Math.min(this.steps.length - 1, this.stepIndex + 1);
      this.statusMessage = '';
      this.statusTone = '';
      this._pushGuideState();
    });
    ipcMain.on('pob-guide:prev-step', () => {
      if (!this.sessionActive || this.completed) return;
      this.stepIndex = Math.max(0, this.stepIndex - 1);
      this.statusMessage = '';
      this.statusTone = '';
      this._pushGuideState();
    });
    ipcMain.on('pob-guide:jump-step', (_e, idx) => {
      if (!this.sessionActive || this.completed) return;
      const n = Number(idx);
      if (Number.isInteger(n) && n >= 0 && n < this.steps.length) {
        this.stepIndex = n;
        this.statusMessage = '';
        this.statusTone = '';
        this._pushGuideState();
      }
    });
    ipcMain.on('pob-guide:import-now', () => {
      if (!this.sessionActive || this.completed) return;
      this.importFromClipboardNow({ manualTrigger: true }).catch(() => {});
    });
    ipcMain.on('pob-guide:close', () => {
      this.stopGuideSession();
    });
  }

  async importFromClipboardNow({ manualTrigger = false, clipOverride = null } = {}) {
    if (!this.sessionActive || this.completed || this.importInFlight) return false;
    const gen = this.sessionGen;
    const charHintAtStart = this.currentCharacterHint;
    this.importInFlight = true;
    try {
      const clip = String(clipOverride !== null ? clipOverride : await clipboardIo.readText()).trim();
      if (gen !== this.sessionGen || !this.sessionActive || this.completed) return false;
      if (clip) {
        if (looksLikePobCode(clip)) {
          if (manualTrigger) {
            this.statusMessage = 'Reading copied Path of Building 2 code...';
            this.statusTone = 'info';
            this._pushGuideState();
          }
          try {
            const xml = await resolvePobInputToXml(clip);
            if (gen !== this.sessionGen || !this.sessionActive || this.completed) return false;
            if (xml && (await this._handleCapturedXml(xml, manualTrigger ? 'clipboard-manual' : 'clipboard', charHintAtStart, gen))) {
              return true;
            }
            if (gen === this.sessionGen && manualTrigger) {
              this.statusMessage = 'Could not decode the copied build code. Click "Generate" and then "Copy" inside Build Sharing (avoid Share if offline), then click "Import Copied Build" again.';
              this.statusTone = 'error';
              this._pushGuideState();
            }
            return false;
          } catch (err) {
            if (gen === this.sessionGen && manualTrigger) {
              this.statusMessage = `Import error: ${err.message || 'Could not resolve copied link/code'}. Try clicking Generate → Copy (raw code) instead of Share.`;
              this.statusTone = 'error';
              this._pushGuideState();
            }
            return false;
          }
        } else if (manualTrigger) {
          this.statusMessage = 'Your clipboard does not hold a Path of Building 2 code yet. Inside Build Sharing above, click "Generate" first, then click "Copy", then click "Import Copied Build"!';
          this.statusTone = 'error';
          this._pushGuideState();
          return false;
        }
      } else if (manualTrigger) {
        // Also check if user saved a .xml build file via Ctrl+S
        const fileImported = await this._checkBuildsFolderForChanges(gen, charHintAtStart);
        if (fileImported) return true;
        if (gen !== this.sessionGen) return false;
        this.statusMessage = 'Clipboard is empty — click "Generate" and then "Copy" in Path of Building 2 first!';
        this.statusTone = 'error';
        this._pushGuideState();
        return false;
      }
      return false;
    } finally {
      // A newer guide session owns the flag once it has started.
      if (gen === this.sessionGen) this.importInFlight = false;
    }
  }

  async _checkBuildsFolderForChanges(expectedGen = this.sessionGen, charHint = this.currentCharacterHint) {
    const dir = getPobBuildsDir(this.customDir);
    if (!fs.existsSync(dir)) return false;
    try {
      for (const f of fs.readdirSync(dir)) {
        if (!f.toLowerCase().endsWith('.xml')) continue;
        const full = path.join(dir, f);
        const st = fs.statSync(full);
        const prevMtime = this.knownBuildFileMtimes.get(full) || 0;
        if (st.mtimeMs > prevMtime) {
          this.knownBuildFileMtimes.set(full, st.mtimeMs);
          const xml = fs.readFileSync(full, 'utf8');
          if (await this._handleCapturedXml(xml, 'pob-file', charHint, expectedGen)) return true;
        }
      }
    } catch {
      // ignore
    }
    return false;
  }

  listSavedBuilds() {
    try {
      return fs
        .readdirSync(this.buildsDir)
        .filter((f) => f.endsWith('.json') && !f.endsWith('.memory.json'))
        .map((f) => {
          try {
            const parsed = JSON.parse(fs.readFileSync(path.join(this.buildsDir, f), 'utf8'));
            return {
              file: f,
              characterName: parsed.characterName || f.replace(/\.json$/, ''),
              level: parsed.level || 1,
              className: parsed.ascendClassName || parsed.className || 'Exile',
              mainSkillName: parsed.mainSkillName || '',
              pobCharacterHash: parsed.pobCharacterHash || '',
              importedAt: parsed.importedAt || null,
            };
          } catch {
            return null;
          }
        })
        .filter(Boolean)
        .sort((a, b) => String(b.importedAt || '').localeCompare(String(a.importedAt || '')));
    } catch {
      return [];
    }
  }

  _upgradeSavedBuildIfStale(saved) {
    if (!saved || typeof saved !== 'object') return saved;
    let changed = false;
    if (saved.rawXml && Number(saved.parserVersion || 0) < 2) {
      try {
        // Explicitly preserve saved.characterName during legacy migration so an XML with a different
        // characterName attribute can NEVER overwrite another character's independently saved build!
        const preservedCharName = String(saved.characterName || '').trim();
        const reparsed = parsePobXml(saved.rawXml, {
          characterNameHint: preservedCharName,
          overrideCharacterName: preservedCharName,
        });
        if (reparsed) {
          const edits = applyPendingQuickEdits(reparsed, {
            gear: pendingQuickGear(saved, reparsed),
            skills: saved.pendingQuickEdits?.skills || [],
          });
          // Only what the XML describes is replaced; everything else on the saved build is the player's.
          const upgraded = {
            ...saved,
            ...reparsed,
            equipped: edits.equipped,
            skills: edits.skills,
            characterName: preservedCharName || reparsed.characterName,
            importedAt: saved.importedAt || reparsed.importedAt,
            source: saved.source || reparsed.source,
            importSource: saved.importSource || '',
            league: saved.league || reparsed.league || '',
            targetBuildInput: saved.targetBuildInput || '',
            targetBuildLabel: saved.targetBuildLabel || '',
            saveRev: Number(saved.saveRev || 0),
            rawXml: saved.rawXml,
            ...(edits.pendingQuickEdits ? { pendingQuickEdits: edits.pendingQuickEdits } : {}),
            quickSwapPendingReimport: Boolean(edits.pendingQuickEdits || saved.quickSwapPendingReimport),
          };
          this.saveBuild(upgraded);
          return upgraded;
        }
      } catch {
        // non-fatal; return original saved build
      }
    }
    if (saved.rawXml && !saved.pobQuestBuffs) {
      try {
        saved.pobQuestBuffs = extractPobQuestRewards(saved.rawXml, saved.level);
        changed = true;
      } catch {
        // non-fatal
      }
    }
    // Migrate legacy note-only Quick Skill entries against the source XML so stale numeric indices
    // can NEVER resolve to an unrelated XML socket group during PoB2 simulation!
    if (saved.rawXml && Array.isArray(saved.skills) && saved.skills.length > 0) {
      try {
        const xmlParsed = parsePobXml(saved.rawXml, { characterNameHint: saved.characterName || '' });
        const xmlSkills = Array.isArray(xmlParsed?.skills) ? xmlParsed.skills : [];
        const xmlByIndex = new Map(xmlSkills.map((sk) => [Number(sk.index), String(sk?.activeSkill?.name || sk?.label || '').trim().toLowerCase()]));
        const xmlNames = new Set(xmlSkills.map((sk) => String(sk?.activeSkill?.name || sk?.label || '').trim().toLowerCase()).filter(Boolean));
        const pendingNames = new Set(
          (Array.isArray(saved.pendingQuickEdits?.skills) ? saved.pendingQuickEdits.skills : [])
            .map((sk) => String(sk?.activeSkill?.name || sk?.label || '').trim().toLowerCase())
            .filter(Boolean)
        );
        let skillsMigrated = false;
        const migratedSkills = saved.skills.map((sk) => {
          if (!sk || typeof sk !== 'object') return sk;
          const skName = String(sk?.activeSkill?.name || sk?.label || '').trim().toLowerCase();
          const idxNum = Number(sk.index);
          const hasNumericIdx = Number.isInteger(idxNum) && idxNum > 0;
          const matchesXmlAtIndex = hasNumericIdx && xmlByIndex.has(idxNum) && xmlByIndex.get(idxNum) === skName;
          const isExplicitNote = Boolean(sk.pendingNoteOnly || sk.quickNoteOnly || (skName && pendingNames.has(skName) && !xmlNames.has(skName)));
          const mismatchedNote = Boolean(hasNumericIdx && skName && !matchesXmlAtIndex && !xmlNames.has(skName));
          if ((isExplicitNote || mismatchedNote) && (!sk.pendingNoteOnly || hasNumericIdx)) {
            skillsMigrated = true;
            return { ...sk, pendingNoteOnly: true, index: null };
          }
          return sk;
        });
        if (skillsMigrated) {
          saved.skills = migratedSkills;
          if (Array.isArray(saved.pendingQuickEdits?.skills)) {
            saved.pendingQuickEdits = {
              ...saved.pendingQuickEdits,
              skills: saved.pendingQuickEdits.skills.map((sk) => (sk && typeof sk === 'object' ? { ...sk, pendingNoteOnly: true, index: null } : sk)),
            };
          }
          changed = true;
        }
      } catch {
        // non-fatal
      }
    }
    if (changed) {
      try { this.saveBuild(saved); } catch { /* ignore */ }
    }
    return saved;
  }

  /**
   * Whose build an import is, compared with the character it is meant for: { name, isNamed, isOther }.
   * PoB2 names no character, so the hash it keeps is compared with the characters this PC knows. Without
   * a name or a hash, only another class or a lower level shows that the build is somebody else's.
   */
  identifyImport(build, expectedName = '') {
    const expected = String(expectedName || '').trim();
    const { explicitXmlCharacterName, pobCharacterHash: hash } = build;
    const saved = expected ? readJsonFile(this._characterFile(expected, '.json')) : null;
    const expectedHash = expected ? characterHashOf({ ...saved, characterName: expected }) : '';
    let name = explicitXmlCharacterName;
    if (!name && hash) {
      name = hash === expectedHash ? expected : this.listSavedBuilds().find((item) => characterHashOf(item) === hash)?.characterName;
    }
    const isOther = Boolean(expected) && (name || (hash && expectedHash)
      ? !sameCharacter(name, expected)
      : Boolean(saved) && isClearlyAnotherCharacter(build, saved));
    if (expected && !isOther) return { name: expected, isNamed: true, isOther };
    return { name: name || unnamedCharacterLabel(build), isNamed: Boolean(name) && !isUnnamedCharacterLabel(name), isOther };
  }

  hasSavedBuildOf(characterName) {
    const hash = hashCharacterName(characterName);
    return this.listSavedBuilds().some((item) => sameCharacter(item.characterName, characterName) || characterHashOf(item) === hash);
  }

  /** A build that was saved before anybody knew its character gets the real name once that is used. */
  _claimUnnamedBuild(characterName) {
    const hash = hashCharacterName(characterName);
    const label = this.listSavedBuilds().find((item) => isUnnamedCharacterLabel(item.characterName) && item.pobCharacterHash === hash)?.characterName;
    if (!label) return null;
    const build = { ...readJsonFile(this._characterFile(label, '.json')), characterName };
    if (typeof this.saveBuild(build) !== 'string') return null;
    const [oldMemory, newMemory] = [label, characterName].map((name) => this._characterFile(name, '.memory.json'));
    if (fs.existsSync(oldMemory) && !fs.existsSync(newMemory)) {
      this._writeCharacterMemory({ ...this.loadCharacterMemory(label), characterName });
      fs.rmSync(oldMemory);
    }
    fs.rmSync(this._characterFile(label, '.json'));
    return build;
  }

  /** The player's agent may answer under the label a build had before its character got a name. */
  _currentName(characterName) {
    const hashStart = isUnnamedCharacterLabel(characterName) ? String(characterName).split('#')[1] : '';
    if (!hashStart || fs.existsSync(this._characterFile(characterName, '.json'))) return characterName;
    return this.listSavedBuilds().find((item) => characterHashOf(item).startsWith(hashStart))?.characterName || characterName;
  }

  loadSavedBuild(characterName = '') {
    const requested = String(characterName || '').trim();
    if (requested) {
      const saved = readJsonFile(this._characterFile(requested, '.json')) || this._claimUnnamedBuild(requested);
      return saved && sameCharacter(saved.characterName, requested) ? this._upgradeSavedBuildIfStale(saved) : null;
    }
    const list = this.listSavedBuilds();
    if (!list.length) return null;
    try {
      return this._upgradeSavedBuildIfStale(JSON.parse(fs.readFileSync(path.join(this.buildsDir, list[0].file), 'utf8')));
    } catch {
      return null;
    }
  }

  saveBuild(build, { expectedSaveRev = null } = {}) {
    if (!build) return null;
    const owner = savedBuildOwner(build);
    const outPath = this._characterFile(owner, '.json');
    const existing = readJsonFile(outPath);
    if (existing && !sameCharacter(savedBuildOwner(existing), owner)) {
      return {
        ok: false,
        error: `${path.basename(outPath)} already holds the saved build of ${savedBuildOwner(existing)}, so ${owner} was not saved over it.`,
      };
    }
    const curRev = Number(existing?.saveRev || 0);
    if (expectedSaveRev !== null && expectedSaveRev !== undefined && Number(expectedSaveRev) !== curRev) {
      return { ok: false, stale: true, currentBuild: existing, saveRev: curRev };
    }
    const nextRev = Math.max(curRev, Number(build.saveRev || 0)) + 1;
    build.saveRev = nextRev;
    const tmp = `${outPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(build, null, 2), 'utf8');
    fs.renameSync(tmp, outPath);
    return outPath;
  }

  updateBuildFields(characterName = '', fieldPatch = {}, { expectedSaveRev = null } = {}) {
    const cleanName = String(characterName || '').trim();
    if (!cleanName || !fieldPatch || typeof fieldPatch !== 'object') {
      return { ok: false, error: 'Invalid build update request.' };
    }
    const existing = this.loadSavedBuild(cleanName);
    if (!existing) {
      return { ok: false, error: 'Saved build not found.' };
    }
    const curRev = Number(existing.saveRev || 0);
    if (expectedSaveRev !== null && expectedSaveRev !== undefined && Number(expectedSaveRev) !== curRev) {
      return { ok: false, stale: true, currentBuild: existing, saveRev: curRev };
    }
    const updated = { ...existing };
    for (const [k, v] of Object.entries(fieldPatch)) {
      if (k === 'saveRev' || k === 'characterName' || k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      if (k === 'equippedSlot' && v && typeof v === 'object' && v.slot) {
        updated.equipped = { ...(updated.equipped || {}), [v.slot]: v.item };
        continue;
      }
      updated[k] = v;
    }
    const res = this.saveBuild(updated, { expectedSaveRev: curRev });
    if (res && typeof res === 'object') return res;
    return { ok: true, build: updated, saveRev: updated.saveRev };
  }

  getDefaultMemory(characterName = '') {
    return normalizeCharacterMemory({
      updatedAt: new Date().toISOString(),
    }, characterName);
  }

  loadCharacterMemory(requestedName = '') {
    const characterName = this._currentName(requestedName);
    const saved = characterName ? readJsonFile(this._characterFile(characterName, '.memory.json')) : null;
    if (!saved || (saved.characterName && !sameCharacter(saved.characterName, characterName))) {
      return this.getDefaultMemory(characterName);
    }
    return normalizeCharacterMemory(saved, characterName);
  }

  _writeCharacterMemory(memory) {
    const memPath = this._characterFile(memory.characterName, '.memory.json');
    const occupant = readJsonFile(memPath)?.characterName;
    if (occupant && !sameCharacter(occupant, memory.characterName)) {
      throw new Error('Cannot save this character’s memory because its file name conflicts with a different character.');
    }
    const tmp = `${memPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(memory, null, 2), 'utf8');
    fs.renameSync(tmp, memPath);
  }

  saveCharacterMemory(requestedName = '', patch = {}) {
    const characterName = this._currentName(requestedName);
    const cur = this.loadCharacterMemory(characterName);
    if (Object.hasOwn(patch, 'upsertFeatureAnswer')) {
      if (!String(characterName).trim()) throw new Error('An agent answer needs the character it belongs to.');
      const next = upsertFeatureAnswer(cur, patch.upsertFeatureAnswer);
      if (next !== cur) this._writeCharacterMemory(next);
      return next;
    }
    const hasGoalUpdate = Object.hasOwn(patch, 'goalUpdate');
    const hasGoalUndo = Object.hasOwn(patch, 'undoGoalUpdate');
    const { goalUpdate, undoGoalUpdate, goalChange: _priorGoalChange, ...ordinaryPatch } = patch;
    patch = ordinaryPatch;
    let exactGoalState = null;
    let goalChange = null;
    if (hasGoalUpdate || hasGoalUndo) {
      const reject = (reason) => ({ ...cur, goalChange: { applied: false, reason } });
      if (!String(characterName).trim() || (hasGoalUpdate && hasGoalUndo)) return reject('invalid');
      if (hasGoalUpdate) {
        if (!goalUpdate || typeof goalUpdate !== 'object') return reject('invalid');
        if (!goalStateMatches(cur, goalUpdate.expected)) return reject('stale');
        const source = goalUpdate.source || 'coach';
        if (!['coach', 'council', 'intake'].includes(source)) return reject('invalid');
        const now = new Date().toISOString();
        const result = applyCoreProfilePatch(cur, goalUpdate.coreProfilePatch, { source, now });
        if (!result.patch) return reject('invalid');
        // Preserve the local intake's editable free-text preference, including a feel-only change.
        // This is a manual input, never an AI-patch field.
        const manualFeel = source === 'intake' ? patch.coreProfile?.playstyleFeel : undefined;
        const manualFeelChanged = typeof manualFeel === 'string' && manualFeel !== cur.coreProfile.playstyleFeel;
        if (!result.changed && !manualFeelChanged) return reject('unchanged');
        exactGoalState = {
          coreProfile: result.memory.coreProfile,
          playstyle: result.memory.playstyle,
          decisions: result.memory.decisions,
        };
        if (manualFeelChanged) {
          exactGoalState.coreProfile = { ...exactGoalState.coreProfile, playstyleFeel: manualFeel, updatedAt: now };
        }
        // Legacy coach death-pattern advice is independent of the two synchronized goal controls.
        if (typeof patch.playstyle?.deathPattern === 'string') {
          exactGoalState.playstyle = { ...exactGoalState.playstyle, deathPattern: patch.playstyle.deathPattern };
        }
        goalChange = {
          applied: true, changes: result.patch,
          previousCoreProfile: result.previousCoreProfile || structuredClone(cur.coreProfile),
          previousPlaystyle: result.previousPlaystyle || structuredClone(cur.playstyle),
          previousDecisions: result.previousDecisions || structuredClone(cur.decisions),
        };
      } else {
        if (!undoGoalUpdate || typeof undoGoalUpdate !== 'object') return reject('invalid');
        const expected = {
          coreProfile: undoGoalUpdate.expectedCoreProfile,
          playstyle: undoGoalUpdate.expectedPlaystyle,
          decisions: undoGoalUpdate.expectedDecisions,
        };
        if (!goalStateMatches(cur, expected)) return reject('stale');
        const previous = {
          coreProfile: undoGoalUpdate.previousCoreProfile,
          playstyle: undoGoalUpdate.previousPlaystyle,
          decisions: undoGoalUpdate.previousDecisions,
        };
        const restored = normalizeCharacterMemory({ ...cur, ...previous, memorySchemaVersion: 2 }, characterName);
        if (!goalStateMatches(restored, previous)) return reject('invalid');
        exactGoalState = previous;
        goalChange = { applied: true, undone: true };
      }
    }
    const isAtomicLocalAgentUpsert = Boolean(patch.upsertLocalAgentMessage && typeof patch.upsertLocalAgentMessage === 'object');
    const isLocalAgentReplay = Boolean(patch.upsertLocalAgentMessageReplay === true);
    let nextMsgs = Array.isArray(cur.chatMessages) ? [...cur.chatMessages] : [];
    let nextArchive = isAtomicLocalAgentUpsert
      ? [...(Array.isArray(cur.chatArchive) ? cur.chatArchive : [])]
      : (Array.isArray(patch.chatArchive) ? [...patch.chatArchive] : [...(Array.isArray(cur.chatArchive) ? cur.chatArchive : [])]);
    const deliveredSet = new Set(Array.isArray(cur.deliveredAgentQuestionIds) ? cur.deliveredAgentQuestionIds.map((x) => String(x || '').trim()).filter(Boolean) : []);
    if (Array.isArray(patch.deliveredAgentQuestionIds)) {
      for (const id of patch.deliveredAgentQuestionIds) {
        const cleanId = String(id || '').trim();
        if (cleanId) deliveredSet.add(cleanId);
      }
    }
    for (const m of [...(Array.isArray(cur.chatArchive) ? cur.chatArchive : []), ...nextArchive]) {
      if (m && m.role === 'assistant' && m.questionId && !m.pendingLocalAgent) {
        deliveredSet.add(String(m.questionId).trim());
      }
    }

    const answerVersionKey = (msg) => {
      if (!msg || typeof msg !== 'object') return '';
      const txtStr = String(msg.text || '').trim();
      if (!txtStr) return '';
      return crypto.createHash('sha1').update(txtStr).digest('hex').slice(0, 16);
    };
    const deliveredVers = { ...(cur.deliveredAgentAnswerVersions || {}) };
    if (isAtomicLocalAgentUpsert) {
      // Narrow atomic upsert against current on-disk state so concurrent Local Agent deliveries
      // NEVER clobber goals, playstyle, decisions, or archived history from a stale renderer snapshot!
      const incomingMsg = { ...patch.upsertLocalAgentMessage };
      const deliveredRevs = (cur.deliveredAnswerRevisions && typeof cur.deliveredAnswerRevisions === 'object')
        ? { ...cur.deliveredAnswerRevisions }
        : {};
      const qid = incomingMsg.questionId ? String(incomingMsg.questionId).trim() : '';
      const isPendingIncoming = Boolean(incomingMsg.pendingLocalAgent);
      const incomingVer = !isPendingIncoming ? answerVersionKey(incomingMsg) : '';
      const incomingRevNum = Number.isInteger(Number(incomingMsg.answerRevision)) && Number(incomingMsg.answerRevision) > 0
        ? Number(incomingMsg.answerRevision)
        : 0;
      const incomingAnsweredMs = incomingMsg.answeredAt ? (Date.parse(incomingMsg.answeredAt) || 0) : 0;
      // A whole-chat save stores answers without touching the revision log, so the stored answer itself
      // counts too; otherwise a late replay of an older revision could still replace it.
      const storedFinal = qid
        ? [...nextMsgs, ...nextArchive].find((m) => m && m.role === 'assistant' && !m.pendingLocalAgent && String(m.questionId || '').trim() === qid)
        : null;
      const prevRevMeta = [
        qid ? deliveredRevs[qid] : null,
        storedFinal && {
          rev: Number(storedFinal.answerRevision) || 0,
          answeredAtMs: Date.parse(storedFinal.answeredAt || '') || 0,
          versionKey: answerVersionKey(storedFinal),
        },
      ].filter(Boolean).sort((a, b) => (b.rev - a.rev) || (b.answeredAtMs - a.answeredAtMs))[0] || null;
      const hasFinalStoredNow = Boolean(
        qid && (
          nextMsgs.some((m) => m && m.role === 'assistant' && !m.pendingLocalAgent && String(m.questionId || '').trim() === qid && String(m.text || '').trim()) ||
          nextArchive.some((m) => m && m.role === 'assistant' && !m.pendingLocalAgent && String(m.questionId || '').trim() === qid && String(m.text || '').trim())
        )
      );
      const hasPendingStubNow = Boolean(
        qid && (
          nextMsgs.some((m) => m && m.role === 'assistant' && m.pendingLocalAgent && String(m.questionId || '').trim() === qid) ||
          nextArchive.some((m) => m && m.role === 'assistant' && m.pendingLocalAgent && String(m.questionId || '').trim() === qid)
        )
      );
      const equalRevisionNeedsRepair = Boolean(
        !isPendingIncoming && qid && prevRevMeta &&
        incomingRevNum === Number(prevRevMeta.rev || 0) &&
        incomingVer === prevRevMeta.versionKey &&
        !hasFinalStoredNow &&
        (hasPendingStubNow || Number(cur.chatClearGen || 0) === 0)
      );
      const isSupersededRevision = Boolean(
        !isPendingIncoming && qid && prevRevMeta && !equalRevisionNeedsRepair && (
          (incomingRevNum > 0 && Number(prevRevMeta.rev || 0) > incomingRevNum) ||
          (incomingRevNum === Number(prevRevMeta.rev || 0) && incomingRevNum > 0 && incomingVer === prevRevMeta.versionKey && !(incomingAnsweredMs > Number(prevRevMeta.answeredAtMs || 0))) ||
          (incomingAnsweredMs > 0 && Number(prevRevMeta.answeredAtMs || 0) > incomingAnsweredMs && !(incomingRevNum > Number(prevRevMeta.rev || 0))) ||
          (isLocalAgentReplay && prevRevMeta.rev > 0 && incomingRevNum === 0)
        )
      );
      if (isSupersededRevision) {
        return cur;
      }
      const recordRevMeta = () => {
        if (!qid || isPendingIncoming) return;
        deliveredRevs[qid] = {
          rev: Math.max(incomingRevNum, Number(prevRevMeta?.rev || 0)),
          answeredAtMs: Math.max(incomingAnsweredMs, Number(prevRevMeta?.answeredAtMs || 0)),
          versionKey: incomingVer || prevRevMeta?.versionKey || '',
        };
      };
      const idx = qid
        ? nextMsgs.findIndex((m) => m && m.role === 'assistant' && String(m.questionId || '').trim() === qid)
        : -1;
      // Only non-pending archived assistant entries count as already delivered!
      const archivedFinal = qid
        ? nextArchive.find((m) => m && m.role === 'assistant' && !m.pendingLocalAgent && String(m.questionId || '').trim() === qid)
        : null;
      const alreadyArchivedFinal = Boolean(archivedFinal);
      const alreadyDelivered = Boolean(qid && (deliveredSet.has(qid) || alreadyArchivedFinal));
      const priorVer = qid ? (deliveredVers[qid] || (archivedFinal ? answerVersionKey(archivedFinal) : '')) : '';
      const isRevisedAnswer = Boolean(!isPendingIncoming && qid && alreadyDelivered && incomingVer && priorVer && incomingVer !== priorVer);
      if (isPendingIncoming) {
        // Never overwrite or re-append a waiting stub if the final answer already arrived via SSE!
        if (!alreadyDelivered && idx < 0) {
          nextMsgs.push(incomingMsg);
        }
      } else {
        // Remove any stale archived pending waiting stub for this questionId once the real answer arrives!
        if (qid) {
          nextArchive = nextArchive.filter((m) => !(m && m.role === 'assistant' && m.pendingLocalAgent && String(m.questionId || '').trim() === qid));
        }
        if (idx >= 0) {
          // Always replace a pending waiting stub or update an existing entry when strictly newer/revised!
          const existing = nextMsgs[idx];
          if (existing.pendingLocalAgent || existing.text !== incomingMsg.text || !isLocalAgentReplay) {
            nextMsgs[idx] = { ...incomingMsg, pendingLocalAgent: false };
          }
          if (qid) {
            deliveredSet.add(qid);
            if (incomingVer) deliveredVers[qid] = incomingVer;
            recordRevMeta();
          }
        } else if (alreadyDelivered && !isRevisedAnswer) {
          // Verify the finalized answer content actually exists in active chat or archive (unless explicitly cleared);
          // if missing or corrupted back to a pending stub, allow replay to repair it!
          const hasFinalStored = Boolean(
            nextMsgs.some((m) => m && m.role === 'assistant' && !m.pendingLocalAgent && String(m.questionId || '').trim() === qid && String(m.text || '').trim()) ||
            nextArchive.some((m) => m && m.role === 'assistant' && !m.pendingLocalAgent && String(m.questionId || '').trim() === qid && String(m.text || '').trim())
          );
          const hasPendingArchivedStub = Boolean(
            (Array.isArray(cur.chatArchive) ? cur.chatArchive : []).some((m) => m && m.role === 'assistant' && m.pendingLocalAgent && String(m.questionId || '').trim() === qid)
          );
          const needsRepair = Boolean(qid && (!hasFinalStored && (hasPendingArchivedStub || Number(cur.chatClearGen || 0) === 0)));
          if (needsRepair) {
            nextArchive = nextArchive.filter((m) => !(m && m.role === 'assistant' && String(m.questionId || '').trim() === qid));
            nextArchive.push({ ...incomingMsg, pendingLocalAgent: false });
            deliveredSet.add(qid);
            if (incomingVer) deliveredVers[qid] = incomingVer;
            recordRevMeta();
          } else {
            // Replay or exact duplicate of an already-delivered (and possibly cleared/archived) answer: do not resurrect,
            // but STILL persist an advancing revision/timestamp watermark so an older revision cannot overwrite it later!
            const advancesWatermark = Boolean(
              qid && (
                incomingRevNum > Number(prevRevMeta?.rev || 0) ||
                incomingAnsweredMs > Number(prevRevMeta?.answeredAtMs || 0)
              )
            );
            if (!advancesWatermark) return cur;
            recordRevMeta();
          }
        } else {
          // If an archived answer is being revised, replace its older archived entry so history stays consistent
          if (qid && isRevisedAnswer) {
            nextArchive = nextArchive.filter((m) => !(m && m.role === 'assistant' && String(m.questionId || '').trim() === qid));
          }
          nextMsgs.push({ ...incomingMsg, pendingLocalAgent: false });
          if (qid) {
            deliveredSet.add(qid);
            if (incomingVer) deliveredVers[qid] = incomingVer;
            recordRevMeta();
          }
        }
      }
      cur._nextDeliveredRevs = deliveredRevs;
      if (nextMsgs.length > 24) {
        const overflow = nextMsgs.slice(0, nextMsgs.length - 24);
        nextArchive = [...nextArchive, ...overflow];
        nextMsgs = nextMsgs.slice(-24);
      }
    } else if (Array.isArray(patch.chatMessages)) {
      // Merge against current on-disk state: swap any pending stub for its already-arrived final
      // Local Agent answer FIRST (before filtering!), and on ordinary non-clear updates preserve
      // concurrent disk final answers so an older HTTP snapshot can NEVER delete a newer SSE answer!
      const isDeliberateClear = patch.clearChatExplicit === true;
      const isDreamConsolidation = patch.isDreamConsolidation === true;
      const staleBeforeClear = Boolean(
        !isDeliberateClear &&
        patch.expectedChatClearGen !== undefined &&
        Number(cur.chatClearGen || 0) !== Number(patch.expectedChatClearGen)
      );
      if (staleBeforeClear) {
        // A Clear Chat committed after this turn began — keep the cleared chat intact instead of resurrecting cleared messages!
        nextMsgs = Array.isArray(cur.chatMessages) ? [...cur.chatMessages] : [];
        nextArchive = Array.isArray(cur.chatArchive) ? [...cur.chatArchive] : [];
      } else {
      const rankAssistantMsgGlobal = (m) => {
        const isFinal = m && !m.pendingLocalAgent ? 1 : 0;
        const rev = Number.isInteger(Number(m?.answerRevision)) ? Number(m.answerRevision) : 0;
        const ts = Date.parse(m?.answeredAt || m?.at || '') || 0;
        return [isFinal, rev, ts];
      };
      const isBetterAssistantMsgGlobal = (cand, curBest) => {
        const a = rankAssistantMsgGlobal(cand);
        const b = rankAssistantMsgGlobal(curBest);
        for (let i = 0; i < 3; i += 1) {
          if (a[i] !== b[i]) return a[i] > b[i];
        }
        return false;
      };
      const diskFinalByQid = new Map();
      // Scan BOTH active chat AND chatArchive on disk so a finalized answer that already moved into
      // chatArchive while Dream consolidation was pending is NEVER overwritten by a stale pending stub!
      const allDiskMessages = [
        ...(Array.isArray(cur.chatArchive) ? cur.chatArchive : []),
        ...nextMsgs,
      ];
      for (const curM of allDiskMessages) {
        const qid = String(curM?.questionId || '').trim();
        if (curM && curM.role === 'assistant' && qid && !curM.pendingLocalAgent) {
          const prevBest = diskFinalByQid.get(qid);
          if (!prevBest || isBetterAssistantMsgGlobal(curM, prevBest)) {
            diskFinalByQid.set(qid, curM);
          }
        }
      }
      // Replace any stale pending waiting stub OR older revision for an already-finalized questionId inside nextArchive
      // BEFORE deduping or marking delivered — so Clear Chat / Dream can NEVER discard a finalized answer!
      if (diskFinalByQid.size > 0) {
        nextArchive = nextArchive.map((m) => {
          const qid = String(m?.questionId || '').trim();
          if (m && m.role === 'assistant' && qid && diskFinalByQid.has(qid)) {
            const curFinal = diskFinalByQid.get(qid);
            if (m.pendingLocalAgent || isBetterAssistantMsgGlobal(curFinal, m)) return curFinal;
          }
          return m;
        });
      }
      const incomingSwapped = patch.chatMessages.map((m) => {
        const qid = String(m?.questionId || '').trim();
        if (m && m.role === 'assistant' && qid && diskFinalByQid.has(qid)) {
          const curFinal = diskFinalByQid.get(qid);
          if (m.pendingLocalAgent || isBetterAssistantMsgGlobal(curFinal, m)) return curFinal;
        }
        return m;
      }).filter((m) => {
        const qid = String(m?.questionId || '').trim();
        if (m?.pendingLocalAgent && qid && (deliveredSet.has(qid) || diskFinalByQid.has(qid))) return false;
        return true;
      });
      // For Dream consolidation: if a pending Local Agent waiting stub was in Dream's archived snapshot
      // and finalized on disk during Dream, keep the final answer in active chat (NOT silently archived or duplicated!).
      if (isDreamConsolidation && diskFinalByQid.size > 0) {
        const hadPendingInIncomingArchive = new Set(
          (Array.isArray(patch.chatArchive) ? patch.chatArchive : [])
            .filter((m) => m && m.role === 'assistant' && m.pendingLocalAgent && m.questionId)
            .map((m) => String(m.questionId).trim())
        );
        for (const qid of hadPendingInIncomingArchive) {
          if (diskFinalByQid.has(qid)) {
            nextArchive = nextArchive.filter((a) => !(a && a.role === 'assistant' && String(a.questionId || '').trim() === qid));
          }
        }
      }
      const mergedQids = new Set(incomingSwapped.filter((m) => m && m.role === 'assistant' && !m.pendingLocalAgent).map((m) => String(m.questionId || '').trim()).filter(Boolean));
      const archivedFinalQids = new Set(
        nextArchive
          .filter((m) => m && m.role === 'assistant' && m.questionId && !m.pendingLocalAgent)
          .map((m) => String(m.questionId).trim())
          .filter(Boolean)
      );
      const msgStableKey = (m) => {
        if (!m || typeof m !== 'object') return '';
        if (m.msgId) return `id:${m.msgId}`;
        if (m.questionId && m.role === 'assistant') return `qid:${String(m.questionId).trim()}`;
        return `raw:${m.role || ''}|${m.at || ''}|${String(m.text || '').slice(0, 120)}`;
      };
      const dreamSnapKeys = isDreamConsolidation && Array.isArray(patch.dreamSnapshotKeys)
        ? new Set(patch.dreamSnapshotKeys.map((k) => String(k || '')).filter(Boolean))
        : null;
      const diskBeforeMsgs = Array.isArray(cur.chatMessages) ? cur.chatMessages : [];
      const dreamBaselineMs = isDreamConsolidation && patch.expectedMemoryUpdatedAt
        ? (Date.parse(patch.expectedMemoryUpdatedAt) || 0)
        : 0;
      if (!isDeliberateClear && !isDreamConsolidation) {
        // Preserve any concurrently delivered final Local Agent answers on disk that were absent from this older snapshot
        // (unless the caller explicitly moved them into chatArchive during a chat clear).
        for (const [qid, curFinal] of diskFinalByQid.entries()) {
          if (!mergedQids.has(qid) && !archivedFinalQids.has(qid)) {
            incomingSwapped.push(curFinal);
            mergedQids.add(qid);
          }
        }
      } else if (isDreamConsolidation) {
        // Transactionally reconcile EVERY concurrent message added on disk since Dream captured its snapshot
        // (ordinary BYOK Coach replies, user prompts, AND late Local Agent answers!) so concurrent answers
        // stay visible in active chat instead of vanishing or getting silently archived!
        const presentKeys = new Set(incomingSwapped.map(msgStableKey).filter(Boolean));
        const lateActiveMsgs = [];
        for (const diskM of diskBeforeMsgs) {
          if (!diskM || !diskM.text) continue;
          const dk = msgStableKey(diskM);
          if (!dk || presentKeys.has(dk)) continue;
          const diskQid = diskM.role === 'assistant' && diskM.questionId ? String(diskM.questionId).trim() : '';
          const msgAtMs = diskM.at ? (Date.parse(diskM.at) || 0) : 0;
          const addedAfterDreamSnap = dreamSnapKeys
            ? !dreamSnapKeys.has(dk)
            : (dreamBaselineMs > 0 && msgAtMs >= dreamBaselineMs);
          const upgradedPendingToFinal = Boolean(diskQid && !diskM.pendingLocalAgent && (!archivedFinalQids.has(diskQid) || addedAfterDreamSnap));
          if (addedAfterDreamSnap || upgradedPendingToFinal) {
            lateActiveMsgs.push(diskM);
            presentKeys.add(dk);
            if (diskQid) {
              mergedQids.add(diskQid);
              // Keep late arriving Local Agent answer in active chat, NOT silently buried in archive!
              nextArchive = nextArchive.filter((a) => !(a && a.role === 'assistant' && String(a.questionId || '').trim() === diskQid));
            }
          }
        }
        if (lateActiveMsgs.length) {
          incomingSwapped.push(...lateActiveMsgs);
        }
        // Reconcile finalized answers strictly by questionId & revision so NO finalized questionId
        // can appear twice in active chat, twice in archive, or in BOTH active chat and archive!
        const rankAssistantMsg = (m) => {
          const isFinal = m && !m.pendingLocalAgent ? 1 : 0;
          const rev = Number.isInteger(Number(m?.answerRevision)) ? Number(m.answerRevision) : 0;
          const ts = Date.parse(m?.answeredAt || m?.at || '') || 0;
          return [isFinal, rev, ts];
        };
        const isBetterAssistantMsg = (cand, curBest) => {
          const a = rankAssistantMsg(cand);
          const b = rankAssistantMsg(curBest);
          for (let i = 0; i < 3; i += 1) {
            if (a[i] !== b[i]) return a[i] > b[i];
          }
          return false;
        };
        const dedupeAssistantByQid = (list) => {
          const bestByQid = new Map();
          for (const m of list) {
            const q = m && m.role === 'assistant' && m.questionId ? String(m.questionId).trim() : '';
            if (!q) continue;
            const prevBest = bestByQid.get(q);
            if (!prevBest || isBetterAssistantMsg(m, prevBest)) {
              bestByQid.set(q, m);
            }
          }
          const emitted = new Set();
          const out = [];
          for (const m of list) {
            const q = m && m.role === 'assistant' && m.questionId ? String(m.questionId).trim() : '';
            if (!q) {
              out.push(m);
              continue;
            }
            if (emitted.has(q)) continue;
            emitted.add(q);
            out.push(bestByQid.get(q));
          }
          return out;
        };
        const dedupedActive = dedupeAssistantByQid(incomingSwapped);
        incomingSwapped.length = 0;
        incomingSwapped.push(...dedupedActive);
        const activeFinalQids = new Set(
          incomingSwapped
            .filter((m) => m && m.role === 'assistant' && m.questionId && !m.pendingLocalAgent)
            .map((m) => String(m.questionId).trim())
            .filter(Boolean)
        );
        for (const qid of activeFinalQids) mergedQids.add(qid);
        nextArchive = dedupeAssistantByQid(
          nextArchive.filter((a) => {
            const aq = a && a.role === 'assistant' && a.questionId ? String(a.questionId).trim() : '';
            return !(aq && activeFinalQids.has(aq));
          })
        );
        archivedFinalQids.clear();
        for (const a of nextArchive) {
          const aq = a && a.role === 'assistant' && a.questionId && !a.pendingLocalAgent ? String(a.questionId).trim() : '';
          if (aq) archivedFinalQids.add(aq);
        }
        for (const [qid, curFinal] of diskFinalByQid.entries()) {
          if (!mergedQids.has(qid)) {
            if (!archivedFinalQids.has(qid)) {
              nextArchive.push(curFinal);
              archivedFinalQids.add(qid);
            }
            deliveredSet.add(qid);
            const v = answerVersionKey(curFinal);
            if (v) deliveredVers[qid] = v;
          }
        }
      } else {
        // Explicit Clear Chat: ensure every cleared final answer on disk is preserved in nextArchive BEFORE marking delivered!
        for (const [qid, curFinal] of diskFinalByQid.entries()) {
          if (!mergedQids.has(qid)) {
            if (!archivedFinalQids.has(qid)) {
              nextArchive.push(curFinal);
              archivedFinalQids.add(qid);
            }
            deliveredSet.add(qid);
            const v = answerVersionKey(curFinal);
            if (v) deliveredVers[qid] = v;
          }
        }
      }
      if (incomingSwapped.length > 24) {
        const overflow = incomingSwapped.slice(0, incomingSwapped.length - 24);
        nextArchive = [...nextArchive, ...overflow];
        nextMsgs = incomingSwapped.slice(-24);
      } else {
        nextMsgs = incomingSwapped;
      }
      }
    }
    // Deduplicate archive while preserving questionId, pendingLocalAgent flag, and msgId!
    // Never mark a pending waiting stub as delivered!
    const seenArc = new Set();
    const dedupedArchive = [];
    for (const m of nextArchive) {
      if (!m || !m.text) continue;
      const qid = m.questionId ? String(m.questionId).trim() : '';
      const isPend = Boolean(m.pendingLocalAgent);
      if (qid && m.role === 'assistant' && !isPend) {
        deliveredSet.add(qid);
        const v = answerVersionKey(m);
        if (v && !deliveredVers[qid]) deliveredVers[qid] = v;
      }
      const k = JSON.stringify([m.at || '', m.role || '', qid, isPend ? 'P' : 'F', String(m.text).slice(0, 4000)]);
      if (seenArc.has(k)) continue;
      seenArc.add(k);
      dedupedArchive.push({
        role: m.role === 'user' ? 'user' : 'assistant',
        text: String(m.text || '').slice(0, 4000),
        at: m.at || '',
        source: m.source || 'coach',
        ...(qid ? { questionId: qid } : {}),
        ...(isPend ? { pendingLocalAgent: true } : {}),
        ...(m.msgId ? { msgId: String(m.msgId) } : {}),
        ...(Number.isInteger(Number(m.answerRevision)) && Number(m.answerRevision) > 0 ? { answerRevision: Number(m.answerRevision) } : {}),
        ...(m.answeredAt ? { answeredAt: String(m.answeredAt) } : {}),
      });
    }
    const baseMerged = isAtomicLocalAgentUpsert
      ? { ...cur }
      : { ...cur, ...patch };
    delete baseMerged.expectedChatClearGen;
    delete baseMerged.dreamSnapshotKeys;
    delete baseMerged.isDreamConsolidation;
    delete baseMerged.clearChatExplicit;
    delete baseMerged.expectedMemoryUpdatedAt;
    delete baseMerged._nextDeliveredRevs;
    if (cur._nextDeliveredRevs) {
      baseMerged.deliveredAnswerRevisions = cur._nextDeliveredRevs;
      delete cur._nextDeliveredRevs;
    }
    const nextUpdatedMs = Math.max(Date.now(), (Date.parse(cur.updatedAt || '') || 0) + 1);
    const nextUpdatedIso = new Date(nextUpdatedMs).toISOString();
    const nextChatClearGen = patch.clearChatExplicit === true
      ? Number(cur.chatClearGen || 0) + 1
      : Number(cur.chatClearGen || 0);
    // Only count genuine goal mutations (coreProfile, decisions, or playstyle farmingGoal/budget/buttons),
    // NOT unrelated Lab/UI settings like waystoneTier, tradeMode, focusTick, or skill checkboxes!
    const changedGoalTopics = new Set();
    if (!isAtomicLocalAgentUpsert && !patch.isDreamConsolidation) {
      const normStr = (v) => String(v ?? '').trim();
      const normList = (v) => {
        if (Array.isArray(v)) return v.map((x) => String(x ?? '').trim()).filter(Boolean);
        if (typeof v === 'string') {
          const t = v.trim();
          return t ? [t] : [];
        }
        return [];
      };
      const diffCoreProfile = (beforeCore = {}, afterCore = {}, { partial = false } = {}) => {
        const hasField = (k) => !partial || Object.prototype.hasOwnProperty.call(afterCore, k);
        const strChanged = (k) => hasField(k) && normStr(afterCore?.[k]) !== normStr(beforeCore?.[k]);
        const listChanged = (k) => hasField(k) && JSON.stringify(normList(afterCore?.[k])) !== JSON.stringify(normList(beforeCore?.[k]));
        if (strChanged('archetype') || strChanged('plannedGoal') || strChanged('buildStyle')) {
          changedGoalTopics.add('archetype');
        }
        if (strChanged('playstyle') || strChanged('playstyleFeel') || strChanged('targetContent') || strChanged('buttonComfort')) {
          changedGoalTopics.add('playstyle');
        }
        if (strChanged('economy') || strChanged('economyMode')) {
          changedGoalTopics.add('economy');
        }
        if (listChanged('keepSkills') || strChanged('mustKeep') || listChanged('avoidSkills')) {
          changedGoalTopics.add('skill');
        }
        if (strChanged('avoidThings') || listChanged('avoidMechanics') || strChanged('extraNotes')) {
          changedGoalTopics.add('general');
        }
      };
      const diffPlaystyle = (beforePs = {}, afterPs = {}, { partial = false } = {}) => {
        const hasField = (k) => !partial || (Object.prototype.hasOwnProperty.call(afterPs, k) && afterPs[k] !== undefined);
        if (hasField('farmingGoal') && normStr(afterPs?.farmingGoal) !== normStr(beforePs?.farmingGoal)) {
          changedGoalTopics.add('playstyle');
        }
        if (hasField('deathPattern') && normStr(afterPs?.deathPattern) !== normStr(beforePs?.deathPattern)) {
          changedGoalTopics.add('playstyle');
        }
        if (hasField('goal') && normStr(afterPs?.goal) !== normStr(beforePs?.goal)) {
          changedGoalTopics.add('playstyle');
        }
        if ((hasField('buttonComfort') && normStr(afterPs?.buttonComfort) !== normStr(beforePs?.buttonComfort)) ||
            (hasField('buttons') && normStr(afterPs?.buttons) !== normStr(beforePs?.buttons))) {
          changedGoalTopics.add('playstyle');
        }
        if (hasField('budget') && normStr(afterPs?.budget) !== normStr(beforePs?.budget)) {
          changedGoalTopics.add('economy');
        }
      };
      const diffDecisions = (beforeDecs = [], afterDecs = []) => {
        const keyOf = (d) => d?.id || `${d?.topic || ''}:${normStr(d?.statement)}`;
        const curByKey = new Map((beforeDecs || []).filter((d) => d && typeof d === 'object').map((d) => [keyOf(d), d]));
        const nextByKey = new Map((afterDecs || []).filter((d) => d && typeof d === 'object').map((d) => [keyOf(d), d]));
        for (const [k, d] of nextByKey.entries()) {
          const prev = curByKey.get(k);
          if (!prev || prev.statement !== d.statement || prev.status !== d.status || prev.topic !== d.topic) {
            if (d?.topic) changedGoalTopics.add(d.topic);
            if (prev?.topic && prev.topic !== d?.topic) changedGoalTopics.add(prev.topic);
          }
        }
        for (const [k, prev] of curByKey.entries()) {
          if (!nextByKey.has(k) && prev?.topic) changedGoalTopics.add(prev.topic);
        }
      };
      if (exactGoalState) {
        diffCoreProfile(cur.coreProfile || {}, exactGoalState.coreProfile || {}, { partial: false });
        diffPlaystyle(cur.playstyle || {}, exactGoalState.playstyle || {}, { partial: false });
        diffDecisions(cur.decisions || [], exactGoalState.decisions || []);
      } else {
        if (patch.coreProfile && typeof patch.coreProfile === 'object') {
          diffCoreProfile(cur.coreProfile || {}, patch.coreProfile, { partial: true });
        }
        if (patch.playstyle && typeof patch.playstyle === 'object') {
          diffPlaystyle(cur.playstyle || {}, patch.playstyle, { partial: true });
        }
        if (Array.isArray(patch.decisions)) {
          diffDecisions(cur.decisions || [], patch.decisions);
        }
      }
    }
    const didGoalMutate = changedGoalTopics.size > 0;
    const nextLastGoalMutationAt = didGoalMutate ? nextUpdatedIso : (cur.lastGoalMutationAt || null);
    const nextLastGoalMutationByTopic = (cur.lastGoalMutationByTopic && typeof cur.lastGoalMutationByTopic === 'object')
      ? { ...cur.lastGoalMutationByTopic }
      : {};
    if (didGoalMutate) {
      for (const topic of changedGoalTopics) nextLastGoalMutationByTopic[topic] = nextUpdatedIso;
    }
    const nextLastGoalMutationTopics = didGoalMutate
      ? [...new Set([...(Array.isArray(cur.lastGoalMutationTopics) ? cur.lastGoalMutationTopics : []), ...changedGoalTopics])]
      : (Array.isArray(cur.lastGoalMutationTopics) ? cur.lastGoalMutationTopics : []);
    baseMerged.lastGoalMutationTopics = nextLastGoalMutationTopics;
    baseMerged.lastGoalMutationByTopic = nextLastGoalMutationByTopic;
    // Protect newer explicit user goal/decision edits AND explicit goal Undos from being overwritten by a stale Dream consolidation!
    let mergedDecisions = cur.decisions;
    if (!isAtomicLocalAgentUpsert) {
      if (exactGoalState) {
        mergedDecisions = exactGoalState.decisions;
      } else if (Array.isArray(patch.decisions)) {
        const baselineMs = patch.expectedMemoryUpdatedAt ? (Date.parse(patch.expectedMemoryUpdatedAt) || 0) : 0;
        const lastGoalMutMs = cur.lastGoalMutationAt ? (Date.parse(cur.lastGoalMutationAt) || 0) : 0;
        const goalMutatedSinceDreamStart = Boolean(
          patch.isDreamConsolidation &&
          lastGoalMutMs > 0 &&
          (!baselineMs || lastGoalMutMs > baselineMs)
        );
        const dreamRevMismatch = Boolean(
          patch.isDreamConsolidation &&
          patch.expectedMemoryUpdatedAt &&
          cur.updatedAt &&
          cur.updatedAt !== patch.expectedMemoryUpdatedAt
        );
        if (goalMutatedSinceDreamStart) {
          // Explicit goal edit(s) or Undo occurred after Dream started:
          // Collect EVERY topic mutated since baselineMs (not just the latest edit!),
          // keep cur.decisions authoritative for mutated topics, AND preserve ALL non-conflicting
          // Dream updates/retirements/additions on unmutated topics!
          const mutatedTopics = new Set();
          for (const [topic, iso] of Object.entries(nextLastGoalMutationByTopic)) {
            const tMs = Date.parse(iso || '') || 0;
            if (!baselineMs || tMs > baselineMs) mutatedTopics.add(topic);
          }
          if (!mutatedTopics.size) {
            for (const t of (Array.isArray(cur.lastGoalMutationTopics) && cur.lastGoalMutationTopics.length
              ? cur.lastGoalMutationTopics
              : ['archetype', 'playstyle', 'economy', 'skill', 'general'])) {
              mutatedTopics.add(t);
            }
          }
          const curUnmutatedIds = new Set(
            (cur.decisions || [])
              .filter((d) => d && (!d.topic || !mutatedTopics.has(d.topic)))
              .map((d) => d.id)
              .filter(Boolean)
          );
          const dreamUnmutatedById = new Map();
          const dreamNewUnmutated = [];
          for (const d of patch.decisions) {
            if (!d || typeof d !== 'object') continue;
            if (d.topic && mutatedTopics.has(d.topic)) continue;
            if (d.id && curUnmutatedIds.has(d.id)) {
              dreamUnmutatedById.set(d.id, d);
            } else if (d.source === 'dream' && d.status !== 'superseded') {
              dreamNewUnmutated.push(d);
            }
          }
          const reconciledCur = (cur.decisions || []).map((d) => {
            if (!d || typeof d !== 'object') return d;
            if (d.topic && mutatedTopics.has(d.topic)) return d;
            return (d.id && dreamUnmutatedById.has(d.id)) ? dreamUnmutatedById.get(d.id) : d;
          });
          const seenKeys = new Set(reconciledCur.map((d) => d?.id || `${d?.topic || ''}:${d?.statement || ''}`).filter(Boolean));
          const safeAdds = dreamNewUnmutated.filter((d) => {
            const key = d.id || `${d.topic || ''}:${d.statement || ''}`;
            if (!key || seenKeys.has(key)) return false;
            seenKeys.add(key);
            return true;
          });
          mergedDecisions = [...reconciledCur, ...safeAdds];
        } else if (dreamRevMismatch) {
          const newerExplicit = (cur.decisions || []).filter((d) => {
            if (!d || typeof d !== 'object') return false;
            const dMs = Date.parse(d.updatedAt || d.createdAt || '') || 0;
            return d.source !== 'dream' && dMs >= baselineMs;
          });
          const newerTopics = new Set(newerExplicit.map((d) => d.topic).filter(Boolean));
          const safeDreamDecisions = patch.decisions.filter((d) => {
            if (!d || typeof d !== 'object') return false;
            // Never let Dream resurrect superseded decisions on a topic that received a newer explicit edit!
            if (d.topic && newerTopics.has(d.topic) && d.source !== 'intake') return false;
            return true;
          });
          const byKey = new Map();
          for (const d of [...safeDreamDecisions, ...newerExplicit]) {
            const key = d?.id || `${d?.topic || ''}:${d?.statement || ''}`;
            if (key) byKey.set(key, d);
          }
          mergedDecisions = [...byKey.values()];
        } else {
          mergedDecisions = patch.decisions.map((d) => (
            d && typeof d === 'object' && !d.createdAt && !d.updatedAt
              ? { ...d, createdAt: nextUpdatedIso, updatedAt: nextUpdatedIso }
              : d
          ));
        }
      }
    }
    const preserveExistingGoalsOnDream = Boolean(patch.isDreamConsolidation);
    const next = normalizeCharacterMemory({
      ...baseMerged,
      characterName: characterName || cur.characterName || 'Exile',
      updatedAt: nextUpdatedIso,
      lastGoalMutationAt: nextLastGoalMutationAt,
      chatClearGen: nextChatClearGen,
      playstyle: (isAtomicLocalAgentUpsert || preserveExistingGoalsOnDream)
        ? cur.playstyle
        : (exactGoalState ? exactGoalState.playstyle : { ...cur.playstyle, ...(patch.playstyle || {}) }),
      coreProfile: (isAtomicLocalAgentUpsert || preserveExistingGoalsOnDream)
        ? cur.coreProfile
        : (exactGoalState ? exactGoalState.coreProfile : { ...cur.coreProfile, ...(patch.coreProfile || {}) }),
      decisions: mergedDecisions,
      memorySchemaVersion: 2,
      chatMessages: nextMsgs,
      chatArchive: dedupedArchive.slice(-400),
      deliveredAgentQuestionIds: [...deliveredSet].slice(-5000),
      deliveredAgentAnswerVersions: deliveredVers,
      recommendationHistory: !isAtomicLocalAgentUpsert && Array.isArray(patch.recommendationHistory)
        ? patch.recommendationHistory.slice(0, 40)
        : cur.recommendationHistory,
      localFeedbackLog: !isAtomicLocalAgentUpsert && Array.isArray(patch.localFeedbackLog)
        ? patch.localFeedbackLog.slice(-40)
        : cur.localFeedbackLog,
      // Written only through upsertFeatureAnswer, so an older snapshot can never roll answers back.
      featureAnswers: cur.featureAnswers,
    }, characterName || cur.characterName);
    // Transport-only commands and undo snapshots must not become part of durable character memory.
    delete next.goalUpdate;
    delete next.undoGoalUpdate;
    delete next.goalChange;
    delete next.upsertLocalAgentMessage;
    delete next.upsertLocalAgentMessageReplay;
    delete next.clearChatExplicit;
    delete next.isDreamConsolidation;
    delete next.expectedMemoryUpdatedAt;
    this._writeCharacterMemory(next);
    if (!goalChange) return next;
    if (!goalChange.undone) {
      goalChange.expectedCoreProfile = structuredClone(next.coreProfile);
      goalChange.expectedPlaystyle = structuredClone(next.playstyle);
      goalChange.expectedDecisions = structuredClone(next.decisions);
    }
    return { ...next, goalChange };
  }

  getStatus(currentCharName = '') {
    const exePath = findPobExecutable(this.customDir);
    const installed = Boolean(exePath);
    const authenticated = installed && isPobAuthenticated(this.customDir);
    const savedBuilds = this.listSavedBuilds();
    const cleanChar = String(currentCharName || '').trim().toLowerCase();
    const hasCurrentChar = Boolean(
      savedBuilds.length &&
      (!cleanChar || savedBuilds.some((b) => String(b.characterName || '').toLowerCase() === cleanChar))
    );

    let stateCode = 'not_installed';
    let buttonLabel = 'Install Path of Building, Connect to GGG, and Import Character';
    if (!installed) {
      stateCode = 'not_installed';
      buttonLabel = 'Install Path of Building, Connect to GGG, and Import Character';
    } else if (hasCurrentChar) {
      // If a character profile is already imported, ALWAYS offer Update Character Sheet
      // (never get stuck on "Connect Path of Building to GGG" after a successful import!)
      stateCode = 'ready_update';
      buttonLabel = 'Update Character Sheet (Opens PoB)';
    } else if (!authenticated) {
      stateCode = 'needs_auth';
      buttonLabel = 'Connect Path of Building to GGG and Import Character (Opens PoB)';
    } else {
      stateCode = 'needs_import';
      buttonLabel = 'Import Character from PoB (Opens PoB)';
    }

    return {
      installed,
      exePath,
      authenticated,
      hasCurrentChar,
      stateCode,
      buttonLabel,
      savedBuilds,
      guideActive: this.sessionActive,
    };
  }

  async _verifyDownloadedInstaller(filePath, expectedSha256 = '') {
    try {
      const st = fs.statSync(filePath);
      if (!st.isFile() || st.size < 65536 || st.size > 300 * 1024 * 1024) {
        return { ok: false, error: 'Downloaded Path of Building 2 installer size is out of expected bounds.' };
      }
      // Verify Windows PE executable header ('MZ')
      const head = Buffer.alloc(2);
      const fd = fs.openSync(filePath, 'r');
      try {
        fs.readSync(fd, head, 0, 2, 0);
      } finally {
        fs.closeSync(fd);
      }
      if (head[0] !== 0x4d || head[1] !== 0x5a) {
        return { ok: false, error: 'Downloaded file is not a valid Windows executable.' };
      }
      // Compute SHA-256 digest and require either matching published GitHub release digest OR valid Authenticode signature!
      const sha256 = await new Promise((resolve, reject) => {
        const hash = crypto.createHash('sha256');
        const rs = fs.createReadStream(filePath);
        rs.on('data', (chunk) => hash.update(chunk));
        rs.on('end', () => resolve(hash.digest('hex').toLowerCase()));
        rs.on('error', reject);
      });
      const cleanExpected = String(expectedSha256 || '').replace(/^sha256:/i, '').trim().toLowerCase();
      if (cleanExpected) {
        if (!/^[a-f0-9]{64}$/.test(cleanExpected) || sha256 !== cleanExpected) {
          return { ok: false, error: 'Installer SHA-256 digest mismatch — refusing to launch unverified executable.' };
        }
        return { ok: true, sha256, verifiedBy: 'github-release-sha256' };
      }
      // Fallback: verify valid Authenticode signature ONLY from the expected Path of Building Community publisher
      // if GitHub release metadata omitted an official SHA-256 digest!
      if (process.platform === 'win32') {
        const { execFileSync } = require('child_process');
        const rawOut = execFileSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            '$sig = Get-AuthenticodeSignature -FilePath $env:POE2_VERIFY_INSTALLER; [pscustomobject]@{ Status = [string]$sig.Status; Subject = [string]$sig.SignerCertificate.Subject } | ConvertTo-Json -Compress',
          ],
          { encoding: 'utf8', windowsHide: true, timeout: 10000, env: { ...process.env, POE2_VERIFY_INSTALLER: filePath } }
        ).trim();
        const parsed = JSON.parse(rawOut || '{}');
        const expectedPublisherRe = /\b(?:Path\s+of\s+Building|PathOfBuildingCommunity|SignPath\s+Foundation|Open\s+Source\s+Developer)/i;
        if (parsed.Status === 'Valid' && typeof parsed.Subject === 'string' && expectedPublisherRe.test(parsed.Subject)) {
          return { ok: true, sha256, verifiedBy: 'authenticode', signer: parsed.Subject };
        }
      }
      return { ok: false, error: 'Could not verify the Path of Building 2 installer digest or expected publisher signature. Please install directly from github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/releases.' };
    } catch (err) {
      return { ok: false, error: `Installer verification failed: ${err.message || err}` };
    }
  }

  async installAndLaunch(characterNameHint = '') {
    if (this._installInFlight) {
      return { ok: false, error: 'Path of Building (PoE2) installation is already in progress.' };
    }
    this._installInFlight = true;
    this.currentCharacterHint = characterNameHint || '';
    const emit = (msg, pct = null) => {
      if (this.onInstallProgress) this.onInstallProgress({ message: msg, percent: pct });
    };

    let outFile = '';
    let writer = null;
    try {
      emit('Checking latest official Path of Building (PoE2) release...', 2);
      let downloadUrl = POB_LATEST_INSTALLER_URL;
      let expectedDigest = '';
      const dlAbort = new AbortController();
      const dlTimeout = setTimeout(() => dlAbort.abort(new Error('Path of Building 2 download timed out.')), 120_000);
      try {
        try {
          const relRes = await fetch('https://api.github.com/repos/PathOfBuildingCommunity/PathOfBuilding-PoE2/releases/latest', {
            headers: { 'User-Agent': 'poe2-companion', Accept: 'application/vnd.github+json' },
            signal: AbortSignal.timeout ? AbortSignal.timeout(15_000) : undefined,
          });
          if (relRes.ok) {
            const relJson = await relRes.json();
            const setupAsset = (Array.isArray(relJson?.assets) ? relJson.assets : []).find(
              (a) => /^PathOfBuildingCommunity-PoE2-Setup.*\.exe$/i.test(String(a?.name || '')) &&
                /^https:\/\/github\.com\/PathOfBuildingCommunity\/PathOfBuilding-PoE2\/releases\/download\//i.test(String(a?.browser_download_url || ''))
            );
            if (setupAsset) {
              downloadUrl = setupAsset.browser_download_url;
              if (typeof setupAsset.digest === 'string' && setupAsset.digest.trim()) {
                expectedDigest = setupAsset.digest.trim();
              }
            }
          }
        } catch {
          // Proceed with canonical URL; verification gate below will still fail closed if digest & signature are missing
        }

        emit('Downloading official Path of Building (PoE2) installer...', 5);
        const res = await fetch(downloadUrl, {
          headers: { 'User-Agent': 'poe2-companion' },
          redirect: 'follow',
          signal: dlAbort.signal,
        });
        if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
        const finalUrl = String(res.url || downloadUrl);
        if (!/^https:\/\/(?:github\.com|objects\.githubusercontent\.com|release-assets\.githubusercontent\.com)\//i.test(finalUrl)) {
          throw new Error('Unexpected download origin for Path of Building 2 installer.');
        }
        const total = Number(res.headers.get('content-length') || 0);
        if (total > 300 * 1024 * 1024) {
          throw new Error('Installer download exceeds safety size limit.');
        }
        outFile = path.join(os.tmpdir(), `PathOfBuildingCommunity-PoE2-Setup-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.exe`);
        writer = fs.createWriteStream(outFile, { flags: 'wx' });
        let streamErr = null;
        const writerDone = new Promise((resolve, reject) => {
          writer.once('error', (err) => {
            streamErr = err;
            reject(err);
          });
          writer.once('finish', resolve);
        });
        // Attach immediate rejection observer so early stream write failures NEVER trigger Node unhandledRejection!
        writerDone.catch(() => {});
        const reader = res.body.getReader();
        let received = 0;

        try {
          while (true) {
            if (streamErr) throw streamErr;
            const { done, value } = await reader.read();
            if (done) break;
            if (streamErr) throw streamErr;
            const buf = Buffer.from(value);
            received += buf.length;
            if (received > 300 * 1024 * 1024) {
              throw new Error('Installer download exceeded safety size limit.');
            }
            if (!writer.write(buf)) {
              await new Promise((resolve, reject) => {
                if (streamErr) return reject(streamErr);
                const onDrain = () => { writer.removeListener('error', onErr); resolve(); };
                const onErr = (err) => { writer.removeListener('drain', onDrain); reject(err); };
                writer.once('drain', onDrain);
                writer.once('error', onErr);
              });
            }
            if (total > 0) {
              const pct = Math.min(92, Math.round((received / total) * 87) + 5);
              emit(`Downloading Path of Building (PoE2)... ${pct}%`, pct);
            }
          }
          if (streamErr) throw streamErr;
          writer.end();
          await writerDone;
          writer = null;
        } catch (pipeErr) {
          try { await reader.cancel(); } catch { /* ignore */ }
          throw pipeErr;
        }
      } finally {
        clearTimeout(dlTimeout);
      }

      emit('Verifying Path of Building (PoE2) installer integrity...', 95);
      const verification = await this._verifyDownloadedInstaller(outFile, expectedDigest);
      if (!verification.ok) {
        try { fs.unlinkSync(outFile); } catch { /* ignore */ }
        throw new Error(verification.error || 'Installer integrity check failed.');
      }

      emit('Installer verified! Finish clicking Next in the installer — PoB2 and the guide will launch automatically when done.', 98);
      const openErr = await shell.openPath(outFile);
      if (openErr) throw new Error(`Could not open installer: ${openErr}`);

      // Watch for PoB2 executable to finish installing, then auto-launch & attach guide!
      if (this.installTimer) clearInterval(this.installTimer);
      let ticks = 0;
      const installedTempFile = outFile;
      this.installTimer = setInterval(async () => {
        ticks += 1;
        if (ticks > 240) {
          clearInterval(this.installTimer);
          this.installTimer = null;
          try { fs.unlinkSync(installedTempFile); } catch { /* ignore */ }
          return;
        }
        invalidatePobDiscoveryCache();
        const exe = findPobExecutable(this.customDir);
        if (exe) {
          clearInterval(this.installTimer);
          this.installTimer = null;
          try { fs.unlinkSync(installedTempFile); } catch { /* ignore */ }
          emit('Path of Building installed! Launching PoB2 & attaching guide overlay...', 100);
          setTimeout(() => {
            this.startGuideSession(this.currentCharacterHint).catch(() => {});
          }, 2200);
        }
      }, 2000);

      return { ok: true, verification };
    } catch (err) {
      if (writer) {
        try { writer.destroy(); } catch { /* ignore */ }
      }
      if (outFile) {
        try { fs.unlinkSync(outFile); } catch { /* ignore */ }
      }
      emit(`Install error: ${err.message}`, null);
      return { ok: false, error: err.message };
    } finally {
      this._installInFlight = false;
    }
  }

  async launchPobIfNeeded() {
    const exePath = findPobExecutable(this.customDir);
    if (!exePath) return { ok: false, error: 'Path of Building (PoE2) is not installed yet.' };

    const bounds = await this.winInput.getPobWindowBounds();
    if (bounds.found) {
      this.launchedPobPid = null; // Never auto-close a PoB2 window the user already had open!
      await this.winInput.focusPob();
      return { ok: true, alreadyRunning: true };
    }

    try {
      const child = spawn(exePath, [], {
        cwd: path.dirname(exePath),
        detached: true,
        stdio: 'ignore',
      });
      const spawnOk = await new Promise((resolve) => {
        let settled = false;
        child.once('error', () => {
          if (!settled) { settled = true; resolve(false); }
        });
        child.once('spawn', () => {
          if (!settled) { settled = true; resolve(true); }
        });
        setTimeout(() => {
          if (!settled) { settled = true; resolve(true); }
        }, 300);
      });
      if (!spawnOk) return { ok: false, error: 'Failed to launch Path of Building (PoE2).' };
      this.launchedPobPid = child.pid || null;
      child.unref();
      return { ok: true, alreadyRunning: false, pid: this.launchedPobPid };
    } catch (err) {
      this.launchedPobPid = null;
      return { ok: false, error: err.message };
    }
  }

  _snapshotBuildFiles() {
    this.knownBuildFileMtimes.clear();
    const dir = getPobBuildsDir(this.customDir);
    if (!fs.existsSync(dir)) return;
    try {
      for (const f of fs.readdirSync(dir)) {
        if (!f.toLowerCase().endsWith('.xml')) continue;
        const full = path.join(dir, f);
        const st = fs.statSync(full);
        this.knownBuildFileMtimes.set(full, st.mtimeMs);
      }
    } catch {
      // ignore
    }
  }

  _createGuideWindow() {
    if (this.guideWindow && !this.guideWindow.isDestroyed()) return;
    this.guideWindow = new BrowserWindow({
      x: 80,
      y: 60,
      width: 1100,
      height: 760,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      backgroundMaterial: 'none',
      hasShadow: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      focusable: false,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, 'pob-guide-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    this.guideWindow.setAlwaysOnTop(true, 'screen-saver');
    this.guideWindow.setIgnoreMouseEvents(true, { forward: true });
    this.guideWindow.loadFile(path.join(__dirname, 'pob-guide.html'));
    this.guideWindow.webContents.once('did-finish-load', () => {
      this._pushGuideState();
    });
    this.guideWindow.on('closed', () => {
      this.guideWindow = null;
    });
  }

  _pushGuideState() {
    if (!this.guideWindow || this.guideWindow.isDestroyed()) return;
    this.guideWindow.webContents.send('pob-guide:state', {
      steps: this.steps,
      stepIndex: this.stepIndex,
      completed: this.completed,
      completedMessage: this.completedMessage,
      statusMessage: this.statusMessage,
      statusTone: this.statusTone,
      importedName: this.importedName,
    });
  }

  async _handleCapturedXml(xmlText, sourceLabel = 'clipboard', charHint = this.currentCharacterHint, expectedGen = this.sessionGen) {
    if (!xmlText || this.completed || !this.sessionActive || expectedGen !== this.sessionGen) return false;
    const expectedCharNorm = String(charHint || '').trim().toLowerCase();
    const build = parsePobXml(xmlText);
    if (!build) return false;
    // Re-check session generation & expected character identity before durable persistence!
    if (this.completed || !this.sessionActive || expectedGen !== this.sessionGen) return false;
    const currentHintNorm = String(this.currentCharacterHint || '').trim().toLowerCase();
    if (expectedCharNorm && currentHintNorm && expectedCharNorm !== currentHintNorm) return false;
    charHint ||= this.currentCharacterHint;
    // The build may belong to a character that is not the active one. It must not replace the active one's saved
    // build, and its linked target guide lives on its own, so carry that over here instead of in the renderer.
    const owner = this.identifyImport(build, charHint);
    build.characterName = owner.name;
    const previous = this.loadSavedBuild(build.characterName);
    if (previous) {
      build.targetBuildInput = previous.targetBuildInput || '';
      build.targetBuildLabel = previous.targetBuildLabel || '';
    }

    const saved = this.saveBuild(build);
    if (typeof saved !== 'string') throw new Error(saved?.error || 'Could not save the imported build.');
    this.completed = true;
    this.importedName = build.characterName;
    let autoClosedPob = false;
    const pidToClose = this.launchedPobPid;
    if (this.shouldAutoClosePob() && pidToClose && this.winInput?.closePobByPid) {
      this.launchedPobPid = null;
      try {
        const closeRes = await this.winInput.closePobByPid(pidToClose);
        autoClosedPob = Boolean(closeRes?.ok);
      } catch {
        autoClosedPob = false;
      }
    }
    if (expectedGen !== this.sessionGen) return false;

    const gearCount = Object.values(build.equipped || {}).filter((it) => it && (it.name || it.baseType)).length;
    const leadBadge = gearCount > 0 ? '✅ Imported' : '⚠ Imported (0 gear slots!)';
    const gearSummary = gearCount > 0
      ? `${gearCount} gear slot${gearCount === 1 ? '' : 's'}`
      : '0 gear slots — make sure you clicked "Items and Skills" in PoB2!';
    const otherNote = owner.isOther ? ` This is not ${charHint}, so the saved build of ${charHint} stays as it is.` : '';
    this.completedMessage = (autoClosedPob
      ? `${leadBadge} ${build.characterName} (Lvl ${build.level} ${build.ascendClassName || build.className}, ${gearSummary}, ${build.skills.length} skill groups) and closed Path of Building 2!`
      : `${leadBadge} ${build.characterName} (Lvl ${build.level} ${build.ascendClassName || build.className}, ${gearSummary}, ${build.skills.length} skill groups)! ` +
        'You can save this profile in PoB if you want, or just close PoB without saving. Future updates take 4 quick clicks (~10s)!') + otherNote;
    this._pushGuideState();

    const analysis = analyzeBuild(build);
    if (this.onBuildImported) {
      this.onBuildImported({
        build,
        analysis,
        source: sourceLabel,
        message: this.completedMessage,
        autoClosedPob,
        expectedCharacterName: charHint || '',
        importGeneration: expectedGen,
      });
    }

    if (autoClosedPob) {
      if (expectedGen === this.sessionGen) this.stopGuideSession();
    } else {
      // Auto-close the PoB guide banner cleanly after 9s so it doesn't linger (bound to this attempt!)
      setTimeout(() => {
        if (this.completed && expectedGen === this.sessionGen) this.stopGuideSession();
      }, 9000);
    }
    return true;
  }

  async startGuideSession(characterNameHint = '') {
    this.sessionGen += 1;
    const activeGen = this.sessionGen;
    this.currentCharacterHint = characterNameHint || '';
    const launched = await this.launchPobIfNeeded();
    if (activeGen !== this.sessionGen) return { ok: false, error: 'Superseded by a newer guide session.' };
    if (!launched.ok) return launched;

    // Take the clipboard baseline before the session goes live, sequence number first: a Copy that
    // lands between the two reads then still counts as new on the next check.
    const baselineSeq = await this._readClipboardSequence();
    const baselineText = await clipboardIo.readText();
    if (activeGen !== this.sessionGen) return { ok: false, error: 'Superseded by a newer guide session.' };

    const alreadyAuthed = isPobAuthenticated(this.customDir);
    this.steps = buildGuideSteps({ needsAuth: !alreadyAuthed });
    this.stepIndex = 0;
    this.completed = false;
    this.completedMessage = '';
    this.statusMessage = '';
    this.statusTone = '';
    this.importedName = '';
    this.importInFlight = false;
    this.sessionActive = true;
    this.lastBoundsKey = '';
    this.lastClipSeq = baselineSeq;
    this.lastClipboardSnapshot = baselineText;
    this._snapshotBuildFiles();
    this._createGuideWindow();

    // 1. Track PoB2 window bounds & snap guide overlay right onto it (ONLY while sessionActive!)
    if (this.trackTimer) clearInterval(this.trackTimer);
    let lostCount = 0;
    const trackedGuideWin = this.guideWindow;
    this.trackTimer = setInterval(async () => {
      if (!this.sessionActive || activeGen !== this.sessionGen || this.guideWindow !== trackedGuideWin || !trackedGuideWin || trackedGuideWin.isDestroyed()) return;
      const b = await this.winInput.getPobWindowBounds().catch(() => ({ found: false }));
      // Revalidate session generation AND exact guideWindow identity AFTER await!
      if (!this.sessionActive || activeGen !== this.sessionGen || this.guideWindow !== trackedGuideWin || !trackedGuideWin || trackedGuideWin.isDestroyed()) return;
      if (!b.found) {
        lostCount += 1;
        if (trackedGuideWin.isVisible()) trackedGuideWin.hide();
        // If PoB2 has been closed for > 15s after we saw it once, end session cleanly
        if (this.lastBoundsKey && lostCount > 30) {
          this.stopGuideSession();
        }
        return;
      }
      lostCount = 0;
      const key = `${b.x},${b.y},${b.width},${b.height}`;
      if (key !== this.lastBoundsKey) {
        this.lastBoundsKey = key;
        trackedGuideWin.setBounds({
          x: Math.round(b.x),
          y: Math.round(b.y),
          width: Math.max(520, Math.round(b.width)),
          height: Math.max(360, Math.round(b.height)),
        });
      }
      if (b.focused) {
        if (!trackedGuideWin.isVisible()) {
          trackedGuideWin.showInactive();
          this._pushGuideState();
        }
      } else if (trackedGuideWin.isVisible()) {
        // Hide guide when user switches back to browser/PoE2 so it never blocks other windows!
        trackedGuideWin.hide();
      }
    }, 450);

    // 2. Watch Settings.xml (auth completion), Clipboard (Generate -> Copy), and Builds/ folder (.xml save)
    if (this.watchTimer) clearInterval(this.watchTimer);
    let watchTickRunning = false;
    this.watchTimer = setInterval(async () => {
      // One check at a time: the clipboard is read asynchronously, so a slow read must not let a
      // second tick import the same copy twice.
      if (watchTickRunning) return;
      watchTickRunning = true;
      try {
        await this._watchTick(activeGen);
      } finally {
        watchTickRunning = false;
      }
    }, 750);

    return { ok: true, alreadyRunning: launched.alreadyRunning };
  }

  // Win32 clipboard sequence number; null when the native helper cannot supply it.
  async _readClipboardSequence() {
    if (typeof this.winInput?.getClipboardSequenceNumber !== 'function') return null;
    return this.winInput.getClipboardSequenceNumber().catch(() => null);
  }

  async _watchTick(activeGen) {
    const isLive = () => this.sessionActive && !this.completed && activeGen === this.sessionGen;
    if (!isLive()) return;

    // Auto-advance Step 2 once PoB2 writes OAuth login to Settings.xml
    const authIdx = this.steps.findIndex((s) => s.id === 'authorize');
    if (authIdx >= 0 && this.stepIndex <= authIdx && isPobAuthenticated(this.customDir)) {
      this.stepIndex = Math.min(this.steps.length - 1, authIdx + 1);
      this._pushGuideState();
    }

    // The sequence number catches a Copy even when the same code was already on the clipboard; the
    // text comparison covers a missing helper.
    const curSeq = await this._readClipboardSequence();
    const clip = await clipboardIo.readText();
    // Leave the baseline alone while a manual import is running, so a copy made meanwhile is still
    // seen as new afterwards.
    if (!isLive() || this.importInFlight) return;
    const seqChanged = curSeq !== null && this.lastClipSeq !== null && curSeq !== this.lastClipSeq;
    const textChanged = Boolean(clip && clip !== this.lastClipboardSnapshot);
    if (seqChanged || textChanged) {
      if (curSeq !== null) this.lastClipSeq = curSeq;
      this.lastClipboardSnapshot = clip;
      if (clip && looksLikePobCode(clip)) {
        const ok = await this.importFromClipboardNow({ manualTrigger: false, clipOverride: clip });
        if (ok || !isLive()) return;
        // Show visible feedback instead of silently swallowing errors!
        this.statusMessage = 'Detected a copied link/code but could not decode it — click Generate → Copy (raw code) or click "Import Copied Build" below to retry.';
        this.statusTone = 'error';
        this._pushGuideState();
      }
    }

    // Also watch PoB2's active Builds/ folder in case user prefers saving with Ctrl+S
    await this._checkBuildsFolderForChanges(activeGen, this.currentCharacterHint);
  }

  stopGuideSession() {
    this.sessionGen += 1;
    this.sessionActive = false;
    if (this.trackTimer) {
      clearInterval(this.trackTimer);
      this.trackTimer = null;
    }
    if (this.watchTimer) {
      clearInterval(this.watchTimer);
      this.watchTimer = null;
    }
    if (this.guideWindow && !this.guideWindow.isDestroyed()) {
      try {
        this.guideWindow.close();
      } catch {
        // ignore
      }
    }
    this.guideWindow = null;
  }

  dispose() {
    this.stopGuideSession();
    if (this.installTimer) {
      clearInterval(this.installTimer);
      this.installTimer = null;
    }
  }
}

module.exports = {
  Pob2Bridge,
  applyPendingQuickEdits,
  buildGuideSteps,
  findPobExecutable,
  isPobAuthenticated,
  POB_LATEST_INSTALLER_URL,
};

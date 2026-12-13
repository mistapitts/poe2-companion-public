const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { BrowserWindow, clipboard, shell, ipcMain } = require('electron');
const { looksLikePobCode, resolvePobInputToXml, parsePobXml, analyzeBuild } = require('../hub/pob-parser');
const { findPobInstallDir, isValidPob2Dir, invalidatePobDiscoveryCache } = require('./pob-engine');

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

function getPobDocsDir() {
  return path.join(os.homedir(), 'Documents', 'Path of Building (PoE2)');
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
 * Never reads, stores, or transmits any token values.
 */
function isPobAuthenticated() {
  const settingsFile = path.join(getPobDocsDir(), 'Settings.xml');
  if (!fs.existsSync(settingsFile)) return false;
  try {
    const raw = fs.readFileSync(settingsFile, 'utf8');
    const accountsTag = raw.match(/<Accounts\b[^>]*>/i);
    if (!accountsTag) return false;
    return /\blastToken\s*=\s*"[^"]{10,}"/i.test(accountsTag[0]);
  } catch {
    return false;
  }
}

function safeFileSlug(name = '') {
  return String(name || 'exile')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48) || 'exile';
}

function buildGuideSteps({ needsAuth }) {
  const steps = [
    {
      id: 'open-import',
      shortTitle: 'Click Import/Export Build',
      instruction: 'Click <strong>Import/Export Build</strong> in the top-left of Path of Building.',
      pointer: { x: 152, y: 56, arrow: '⬅', label: 'Click Import/Export Build' },
    },
  ];
  if (needsAuth) {
    steps.push({
      id: 'authorize',
      shortTitle: 'Authorize with Path of Exile',
      instruction: 'Click <strong>Authorize with Path of Exile</strong> — your browser will open to sign in/approve. This guide advances automatically once connected!',
      pointer: { x: 560, y: 108, arrow: '⬅', label: 'Click Authorize with Path of Exile' },
    });
  }
  steps.push(
    {
      id: 'import-char',
      shortTitle: 'Pick Character & Import Both',
      instruction: 'Choose your character (change League if needed), leave the 3 Delete boxes checked, then click <strong>Passive Tree and Jewels</strong> followed by <strong>Items and Skills</strong>.',
      pointer: { x: 910, y: 192, arrow: '⬅', label: 'Click Passive Tree, then Items & Skills' },
    },
    {
      id: 'generate-copy',
      shortTitle: 'Click Generate → Copy',
      instruction: 'In <strong>Build Sharing</strong> right below, click <strong>Generate</strong> and then <strong>Copy</strong> — PoE2 Companion catches it automatically (no need to paste or save!).',
      pointer: { x: 975, y: 295, arrow: '⬅', label: 'Click Generate, then Copy!' },
    }
  );
  return steps;
}

class Pob2Bridge {
  constructor({ userDataDir, winInput, onBuildImported, onInstallProgress, shouldAutoClosePob }) {
    this.buildsDir = path.join(userDataDir, 'builds');
    fs.mkdirSync(this.buildsDir, { recursive: true });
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
    this.importedName = '';
    this.lastClipboardSnapshot = '';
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

  _registerGuideIpc() {
    ipcMain.on('pob-guide:hover-passthrough', (_e, allowClick) => {
      if (!this.guideWindow || this.guideWindow.isDestroyed()) return;
      this.guideWindow.setIgnoreMouseEvents(!allowClick, { forward: true });
    });
    ipcMain.on('pob-guide:next-step', () => {
      if (!this.sessionActive || this.completed) return;
      this.stepIndex = Math.min(this.steps.length - 1, this.stepIndex + 1);
      this._pushGuideState();
    });
    ipcMain.on('pob-guide:prev-step', () => {
      if (!this.sessionActive || this.completed) return;
      this.stepIndex = Math.max(0, this.stepIndex - 1);
      this._pushGuideState();
    });
    ipcMain.on('pob-guide:close', () => {
      this.stopGuideSession();
    });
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

  loadSavedBuild(characterName = '') {
    if (characterName) {
      const target = path.join(this.buildsDir, `${safeFileSlug(characterName)}.json`);
      if (fs.existsSync(target)) {
        try {
          return JSON.parse(fs.readFileSync(target, 'utf8'));
        } catch {
          // fall through
        }
      }
    }
    const list = this.listSavedBuilds();
    if (!list.length) return null;
    try {
      return JSON.parse(fs.readFileSync(path.join(this.buildsDir, list[0].file), 'utf8'));
    } catch {
      return null;
    }
  }

  saveBuild(build) {
    if (!build) return null;
    const slug = safeFileSlug(build.characterName || `${build.className || 'exile'}_${build.level || 1}`);
    const outPath = path.join(this.buildsDir, `${slug}.json`);
    const tmp = `${outPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(build, null, 2), 'utf8');
    fs.renameSync(tmp, outPath);
    return outPath;
  }

  getDefaultMemory(characterName = '') {
    return {
      characterName: characterName || 'Exile',
      updatedAt: new Date().toISOString(),
      playstyle: {
        waystoneTier: 'auto',
        farmingGoal: 'balanced',
        buttonComfort: 'medium',
        sliderMode: 'auto',
        focusTick: 4,
        manualBuffsUsed: {},
        deathPattern: '',
      },
      dreamNotes: [],
      cachedAnointments: null,
      cachedAnointmentsAt: null,
      chatMessages: [],
      recommendationHistory: [],
    };
  }

  loadCharacterMemory(characterName = '') {
    const defaults = this.getDefaultMemory(characterName);
    if (!characterName) return defaults;
    const slug = safeFileSlug(characterName);
    const memPath = path.join(this.buildsDir, `${slug}.memory.json`);
    if (!fs.existsSync(memPath)) return defaults;
    try {
      const saved = JSON.parse(fs.readFileSync(memPath, 'utf8').replace(/^\uFEFF/, ''));
      return {
        ...defaults,
        ...saved,
        playstyle: { ...defaults.playstyle, ...(saved.playstyle || {}) },
        dreamNotes: Array.isArray(saved.dreamNotes) ? saved.dreamNotes : [],
        chatMessages: Array.isArray(saved.chatMessages) ? saved.chatMessages : [],
        recommendationHistory: Array.isArray(saved.recommendationHistory) ? saved.recommendationHistory : [],
      };
    } catch {
      return defaults;
    }
  }

  saveCharacterMemory(characterName = '', patch = {}) {
    const cur = this.loadCharacterMemory(characterName);
    const next = {
      ...cur,
      ...patch,
      characterName: characterName || cur.characterName || 'Exile',
      updatedAt: new Date().toISOString(),
      playstyle: { ...cur.playstyle, ...(patch.playstyle || {}) },
      dreamNotes: Array.isArray(patch.dreamNotes) ? patch.dreamNotes.slice(-24) : cur.dreamNotes,
      chatMessages: Array.isArray(patch.chatMessages) ? patch.chatMessages.slice(-24) : cur.chatMessages,
      recommendationHistory: Array.isArray(patch.recommendationHistory)
        ? patch.recommendationHistory.slice(0, 40)
        : cur.recommendationHistory,
    };
    const slug = safeFileSlug(next.characterName);
    const memPath = path.join(this.buildsDir, `${slug}.memory.json`);
    const tmp = `${memPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmp, memPath);
    return next;
  }

  getStatus(currentCharName = '') {
    const exePath = findPobExecutable(this.customDir);
    const installed = Boolean(exePath);
    const authenticated = installed && isPobAuthenticated();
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
    } else if (!authenticated) {
      stateCode = 'needs_auth';
      buttonLabel = 'Connect Path of Building to GGG and Import Character (Opens PoB)';
    } else if (!hasCurrentChar) {
      stateCode = 'needs_import';
      buttonLabel = 'Import Character from PoB (Opens PoB)';
    } else {
      stateCode = 'ready_update';
      buttonLabel = 'Update Character Sheet (Opens PoB)';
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

  async installAndLaunch(characterNameHint = '') {
    this.currentCharacterHint = characterNameHint || '';
    const emit = (msg, pct = null) => {
      if (this.onInstallProgress) this.onInstallProgress({ message: msg, percent: pct });
    };

    try {
      emit('Downloading official Path of Building (PoE2) installer...', 5);
      const res = await fetch(POB_LATEST_INSTALLER_URL, {
        headers: { 'User-Agent': 'poe2-companion' },
        redirect: 'follow',
      });
      if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
      const total = Number(res.headers.get('content-length') || 0);
      const outFile = path.join(os.tmpdir(), 'PathOfBuildingCommunity-PoE2-Setup.exe');
      const writer = fs.createWriteStream(outFile);
      const reader = res.body.getReader();
      let received = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        writer.write(Buffer.from(value));
        received += value.length;
        if (total > 0) {
          const pct = Math.min(95, Math.round((received / total) * 90) + 5);
          emit(`Downloading Path of Building (PoE2)... ${pct}%`, pct);
        }
      }
      await new Promise((resolve, reject) => {
        writer.on('finish', resolve);
        writer.on('error', reject);
        writer.end();
      });

      emit('Installer downloaded! Finish clicking Next in the installer — PoB2 and the guide will launch automatically when done.', 98);
      await shell.openPath(outFile);

      // Watch for PoB2 executable to finish installing, then auto-launch & attach guide!
      if (this.installTimer) clearInterval(this.installTimer);
      let ticks = 0;
      this.installTimer = setInterval(async () => {
        ticks += 1;
        if (ticks > 240) {
          clearInterval(this.installTimer);
          this.installTimer = null;
          return;
        }
        const exe = findPobExecutable(this.customDir);
        if (exe) {
          clearInterval(this.installTimer);
          this.installTimer = null;
          emit('Path of Building installed! Launching PoB2 & attaching guide overlay...', 100);
          setTimeout(() => {
            this.startGuideSession(this.currentCharacterHint).catch(() => {});
          }, 2200);
        }
      }, 2000);

      return { ok: true };
    } catch (err) {
      emit(`Install error: ${err.message}`, null);
      return { ok: false, error: err.message };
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
    const dir = path.join(getPobDocsDir(), 'Builds');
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
      importedName: this.importedName,
    });
  }

  async _handleCapturedXml(xmlText, sourceLabel = 'clipboard') {
    if (!xmlText || this.completed) return false;
    const build = parsePobXml(xmlText, { characterNameHint: this.currentCharacterHint });
    if (!build) return false;

    this.saveBuild(build);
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

    this.completedMessage = autoClosedPob
      ? `✅ Imported ${build.characterName} (Lvl ${build.level} ${build.ascendClassName || build.className}, ${build.skills.length} skill groups) and closed Path of Building 2!`
      : `✅ Imported ${build.characterName} (Lvl ${build.level} ${build.ascendClassName || build.className}, ${build.skills.length} skill groups)! ` +
        'You can save this profile in PoB if you want, or just close PoB without saving. Future updates take 4 quick clicks (~10s)!';
    this._pushGuideState();

    const analysis = analyzeBuild(build);
    if (this.onBuildImported) {
      this.onBuildImported({ build, analysis, source: sourceLabel, message: this.completedMessage, autoClosedPob });
    }

    if (autoClosedPob) {
      this.stopGuideSession();
    } else {
      // Auto-close the PoB guide banner cleanly after 9s so it doesn't linger
      setTimeout(() => {
        if (this.completed) this.stopGuideSession();
      }, 9000);
    }
    return true;
  }

  async startGuideSession(characterNameHint = '') {
    this.currentCharacterHint = characterNameHint || '';
    const launched = await this.launchPobIfNeeded();
    if (!launched.ok) return launched;

    const alreadyAuthed = isPobAuthenticated();
    this.steps = buildGuideSteps({ needsAuth: !alreadyAuthed });
    this.stepIndex = 0;
    this.completed = false;
    this.completedMessage = '';
    this.importedName = '';
    this.sessionActive = true;
    this.lastBoundsKey = '';
    this.lastClipboardSnapshot = clipboard.readText() || '';
    this._snapshotBuildFiles();
    this._createGuideWindow();

    // 1. Track PoB2 window bounds & snap guide overlay right onto it (ONLY while sessionActive!)
    if (this.trackTimer) clearInterval(this.trackTimer);
    let lostCount = 0;
    this.trackTimer = setInterval(async () => {
      if (!this.sessionActive || !this.guideWindow || this.guideWindow.isDestroyed()) return;
      const b = await this.winInput.getPobWindowBounds();
      if (!b.found) {
        lostCount += 1;
        if (this.guideWindow.isVisible()) this.guideWindow.hide();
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
        this.guideWindow.setBounds({
          x: Math.round(b.x),
          y: Math.round(b.y),
          width: Math.max(520, Math.round(b.width)),
          height: Math.max(360, Math.round(b.height)),
        });
      }
      if (b.focused) {
        if (!this.guideWindow.isVisible()) {
          this.guideWindow.showInactive();
          this._pushGuideState();
        }
      } else if (this.guideWindow.isVisible()) {
        // Hide guide when user switches back to browser/PoE2 so it never blocks other windows!
        this.guideWindow.hide();
      }
    }, 450);

    // 2. Watch Settings.xml (auth completion), Clipboard (Generate -> Copy), and Builds/ folder (.xml save)
    if (this.watchTimer) clearInterval(this.watchTimer);
    this.watchTimer = setInterval(async () => {
      if (!this.sessionActive || this.completed) return;

      // Auto-advance Step 2 once PoB2 writes OAuth login to Settings.xml
      const authIdx = this.steps.findIndex((s) => s.id === 'authorize');
      if (authIdx >= 0 && this.stepIndex <= authIdx && isPobAuthenticated()) {
        this.stepIndex = Math.min(this.steps.length - 1, authIdx + 1);
        this._pushGuideState();
      }

      // Check clipboard for newly copied PoB2 build code (Generate -> Copy)
      const clip = clipboard.readText() || '';
      if (clip && clip !== this.lastClipboardSnapshot) {
        this.lastClipboardSnapshot = clip;
        if (looksLikePobCode(clip)) {
          try {
            const xml = await resolvePobInputToXml(clip);
            if (xml && (await this._handleCapturedXml(xml, 'clipboard'))) return;
          } catch {
            // ignore non-build clipboard
          }
        }
      }

      // Also watch Builds/ folder in case user prefers saving with Ctrl+S
      const dir = path.join(getPobDocsDir(), 'Builds');
      if (fs.existsSync(dir)) {
        try {
          for (const f of fs.readdirSync(dir)) {
            if (!f.toLowerCase().endsWith('.xml')) continue;
            const full = path.join(dir, f);
            const st = fs.statSync(full);
            const prevMtime = this.knownBuildFileMtimes.get(full) || 0;
            if (st.mtimeMs > prevMtime + 200) {
              this.knownBuildFileMtimes.set(full, st.mtimeMs);
              const xml = fs.readFileSync(full, 'utf8');
              if (await this._handleCapturedXml(xml, 'pob-file')) return;
            }
          }
        } catch {
          // ignore
        }
      }
    }, 750);

    return { ok: true, alreadyRunning: launched.alreadyRunning };
  }

  stopGuideSession() {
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
  findPobExecutable,
  isPobAuthenticated,
  POB_LATEST_INSTALLER_URL,
};

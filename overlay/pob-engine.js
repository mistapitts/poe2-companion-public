const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { spawn, execFile } = require('child_process');

/**
 * Local Read-Only Headless Path of Building 2 Engine Controller.
 *
 * Uses the user's already-installed Path of Building Community (PoE2) LuaJIT DLL (`lua51.dll`)
 * and Lua codebase via a lightweight PowerShell P/Invoke host.
 *
 * Guarantees:
 * - Zero extra binaries to download or sign
 * - 100% read-only (never touches PoB2 Settings.xml or saved Builds/)
 * - Lazy-started ONLY when Build Advisor runs a simulation
 * - BelowNormal CPU priority + automatic 5-minute idle shutdown (0% CPU/RAM during gameplay!)
 * - Graceful `{ available: false }` fallback if PoB2 is not installed
 */

const IDLE_SHUTDOWN_MS = 5 * 60 * 1000;

function encodeXmlToPobCode(xmlText = '') {
  if (!xmlText || !String(xmlText).includes('<PathOfBuilding')) return '';
  const deflated = zlib.deflateSync(Buffer.from(String(xmlText), 'utf8'));
  return deflated.toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
}

/**
 * Sanitizes PoE 2 item text copied from the Trade site or in-game (Alt+Ctrl+C advanced copy)
 * before handing it to PoB2's Item parser so Trade annotations never cause bogus -60% DPS drops.
 * Strips `{ Prefix Modifier ... }` / `{ Suffix Modifier ... }` headers, `(min-max)` roll ranges,
 * and `Note: ~price ...` lines while preserving all real mod tags like `(implicit)`, `(rune)`, `(fractured)`.
 */
function sanitizePoe2ItemTextForPob(rawText = '') {
  const src = String(rawText || '').replace(/\r\n/g, '\n');
  if (!src.trim()) return '';
  const out = [];
  for (const rawLine of src.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    // Skip stash/trade price note lines (preserve native PoB2 `{ Prefix/Suffix Modifier ... }` headers so PoB2 retains mod tags/flags!)
    if (/^Note:\s*~?(?:b\/o|price)\b/i.test(line)) continue;
    if (/^\{[^}]*\}$/.test(line)) {
      out.push(line);
      continue;
    }
    // Strip inline Trade roll-range annotations like `18(15-20)%` -> `18%` and `(tier: 1)` hints
    // without touching valid PoB tags like `(implicit)`, `(rune)`, `(augmented)`, `(local)`!
    const cleaned = line
      .replace(/([+-]?\d+(?:\.\d+)?)\s*\(\s*[+-]?\d+(?:\.\d+)?\s*[-–—]\s*[+-]?\d+(?:\.\d+)?\s*\)/g, '$1')
      .replace(/\s*\(\s*tier\s*:?\s*\d+\s*\)/gi, '')
      .replace(/\[[^|\]]+\|([^\]]+)\]/g, '$1')
      .replace(/\s{2,}/g, ' ')
      .trim();
    if (cleaned) out.push(cleaned);
  }
  return out.join('\n');
}

function isValidPob2Dir(dir) {
  if (!dir) return false;
  try {
    if (!fs.existsSync(path.join(dir, 'lua51.dll')) || !fs.existsSync(path.join(dir, 'Launch.lua'))) {
      return false;
    }
    // Strictly distinguish Path of Building (PoE2) from Path of Building (PoE1)!
    if (fs.existsSync(path.join(dir, 'Path of Building-PoE2.exe'))) return true;
    const manifestPath = path.join(dir, 'manifest.xml');
    if (fs.existsSync(manifestPath)) {
      const head = fs.readFileSync(manifestPath, 'utf8').slice(0, 2048);
      if (/PathOfBuilding-PoE2|PoE2/i.test(head)) return true;
      if (/PathOfBuildingCommunity\/PathOfBuilding["'/\s>]/i.test(head)) return false;
    }
    if (fs.existsSync(path.join(dir, 'Modules', 'BuildExportPoE2.lua'))) return true;
    return false;
  } catch {
    return false;
  }
}

let cachedPob2DirResult = { initialized: false, dir: null, customDir: '' };
let cachedRegistryPob2Dirs = [];
let registryScanInFlight = false;

function invalidatePobDiscoveryCache() {
  cachedPob2DirResult = { initialized: false, dir: null, customDir: '' };
  cachedRegistryPob2Dirs = [];
}

function warmPobDiscoveryCache() {
  if (process.platform !== 'win32' || registryScanInFlight) return;
  registryScanInFlight = true;
  const regRoots = [
    'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  ];
  const found = new Set();
  let remaining = regRoots.length;
  for (const root of regRoots) {
    execFile(
      'reg.exe',
      ['query', root, '/s', '/f', 'Path of Building'],
      { encoding: 'utf8', timeout: 2200, windowsHide: true },
      (_err, stdout) => {
        try {
          if (stdout) {
            const blocks = stdout.split(/\r?\n\r?\n+/);
            for (const blk of blocks) {
              if (!/poe2/i.test(blk)) continue;
              for (const ln of blk.split(/\r?\n/)) {
                const m = ln.match(/^\s*(?:InstallLocation|DisplayIcon|UninstallString)\s+REG_\w+\s+(.+)$/i);
                if (!m) continue;
                let raw = m[1].trim().replace(/^"+|"+$/g, '');
                raw = raw.replace(/,\d+$/, '').replace(/\s+\/.*$/, '').trim().replace(/^"+|"+$/g, '');
                const dir = /\.(?:exe|ico)$/i.test(raw) ? path.dirname(raw) : raw;
                if (dir && isValidPob2Dir(dir)) found.add(path.resolve(dir));
              }
            }
          }
        } catch {
          // ignore
        }
        remaining -= 1;
        if (remaining <= 0) {
          registryScanInFlight = false;
          if (found.size > 0) {
            cachedRegistryPob2Dirs = Array.from(found);
            cachedPob2DirResult.initialized = false;
          }
        }
      }
    );
  }
}

function findPobInstallDir(customDir = '') {
  const cleanCustom = String(customDir || '').trim();
  if (cleanCustom && isValidPob2Dir(cleanCustom)) return cleanCustom;
  if (cachedPob2DirResult.initialized && cachedPob2DirResult.customDir === cleanCustom) {
    if (!cachedPob2DirResult.dir || isValidPob2Dir(cachedPob2DirResult.dir)) {
      return cachedPob2DirResult.dir;
    }
  }
  const folderNames = [
    'Path of Building Community (PoE2)',
    'Path of Building (PoE2)',
    'PathOfBuilding-PoE2',
    'PathOfBuildingCommunity-PoE2',
  ];
  const roots = [
    process.env.APPDATA || '',
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs') : '',
    process.env.LOCALAPPDATA || '',
    process.env.ProgramFiles || 'C:\\Program Files',
    process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    process.env.ProgramData || 'C:\\ProgramData',
    'C:\\Games',
  ].filter(Boolean);

  for (const r of roots) {
    for (const fn of folderNames) {
      const dir = path.join(r, fn);
      if (isValidPob2Dir(dir)) {
        cachedPob2DirResult = { initialized: true, dir, customDir: cleanCustom };
        return dir;
      }
    }
  }
  for (const dir of cachedRegistryPob2Dirs) {
    if (isValidPob2Dir(dir)) {
      cachedPob2DirResult = { initialized: true, dir, customDir: cleanCustom };
      return dir;
    }
  }
  warmPobDiscoveryCache();
  cachedPob2DirResult = { initialized: true, dir: null, customDir: cleanCustom };
  return null;
}

const { StringDecoder } = require('string_decoder');

function resolveHeadlessAssetsDir() {
  // CRITICAL: External lua51.dll CANNOT read files inside Electron's virtual `app.asar`!
  // Always prefer real physical directories (`app.asar.unpacked` or dev `overlay/pob-headless`) and NEVER return a virtual `.asar` path.
  const isVirtualAsar = (p) => /(?:^|[\\/])app\.asar(?:[\\/]|$)/i.test(p) && !/app\.asar\.unpacked/i.test(p);
  const candidates = [
    path.join(__dirname.replace(/app\.asar(?=[\\/]|$)/i, 'app.asar.unpacked'), 'pob-headless'),
    path.join(process.resourcesPath || '', 'app.asar.unpacked', 'overlay', 'pob-headless'),
    path.join(process.resourcesPath || '', 'pob-headless'),
    path.join(__dirname, 'pob-headless'),
  ].filter((p) => p && !isVirtualAsar(p));
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'pob_worker.lua')) && fs.existsSync(path.join(dir, '_SimpleGraphic.def.lua'))) {
      return dir;
    }
  }
  return null;
}

class Pob2HeadlessEngine {
  constructor() {
    this.proc = null;
    this.readyPromise = null;
    this.ready = false;
    this.buffer = '';
    this.reqSeq = 0;
    this.pending = new Map();
    this.idleTimer = null;
    this.pobVersion = null;
    this.lastError = null;
    this.customDir = '';
    this._serialChain = Promise.resolve();
    this._cancelGen = 0;
  }

  setCustomDir(dir = '') {
    const next = String(dir || '').trim();
    invalidatePobDiscoveryCache();
    if (next !== this.customDir) {
      this.customDir = next;
      this.stop();
    }
  }

  cancelActive() {
    this._cancelGen += 1;
    let hadPending = false;
    for (const [id, entry] of this.pending) {
      hadPending = true;
      this.pending.delete(id);
      clearTimeout(entry.timer);
      entry.resolve({ ok: false, cancelled: true, error: 'Calculation cancelled.' });
    }
    if (typeof this._cancelBoot === 'function') {
      hadPending = true;
      const cancelBoot = this._cancelBoot;
      this._cancelBoot = null;
      cancelBoot();
    }
    if (this.proc) {
      const oldProc = this.proc;
      this.proc = null;
      try { oldProc.kill(); } catch { /* ignore */ }
    }
    this.ready = false;
    this.readyPromise = null;
    return { ok: true, cancelled: hadPending };
  }

  getAvailability() {
    if (process.platform !== 'win32') {
      return { available: false, reason: 'Windows only' };
    }
    const pobDir = findPobInstallDir(this.customDir);
    if (!pobDir) {
      return { available: false, reason: 'Path of Building 2 not installed', customDir: this.customDir };
    }
    const headlessDir = resolveHeadlessAssetsDir();
    if (!headlessDir) {
      return { available: false, reason: 'Headless worker scripts missing', pobDir };
    }
    return { available: true, pobDir, headlessDir, running: Boolean(this.proc && this.ready), pobVersion: this.pobVersion, customDir: this.customDir };
  }

  _resetIdleTimer() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.stop();
    }, IDLE_SHUTDOWN_MS);
  }

  async ensureStarted() {
    if (this.proc && this.ready) {
      this._resetIdleTimer();
      return { ok: true, pobVersion: this.pobVersion };
    }
    if (this.readyPromise) return this.readyPromise;

    const avail = this.getAvailability();
    if (!avail.available) {
      return { ok: false, available: false, error: avail.reason };
    }

    const bootPromise = new Promise((resolve) => {
      const { pobDir, headlessDir } = avail;
      const workerLua = path.join(headlessDir, 'pob_worker.lua');

      const psHost = `
$ErrorActionPreference = 'Stop'
try { [System.Diagnostics.Process]::GetCurrentProcess().PriorityClass = [System.Diagnostics.ProcessPriorityClass]::BelowNormal } catch {}
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class PobLua51 {
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool SetDllDirectory(string lpPathName);
  [DllImport("lua51.dll", CallingConvention = CallingConvention.Cdecl)] public static extern IntPtr luaL_newstate();
  [DllImport("lua51.dll", CallingConvention = CallingConvention.Cdecl)] public static extern void luaL_openlibs(IntPtr L);
  [DllImport("lua51.dll", CallingConvention = CallingConvention.Cdecl)] public static extern int luaL_loadfile(IntPtr L, string filename);
  [DllImport("lua51.dll", CallingConvention = CallingConvention.Cdecl)] public static extern int lua_pcall(IntPtr L, int nargs, int nresults, int errfunc);
  [DllImport("lua51.dll", CallingConvention = CallingConvention.Cdecl)] public static extern IntPtr lua_tolstring(IntPtr L, int index, out UIntPtr len);
  [DllImport("lua51.dll", CallingConvention = CallingConvention.Cdecl)] public static extern void lua_close(IntPtr L);
  public static string GetStr(IntPtr L, int idx) {
    UIntPtr len;
    IntPtr p = lua_tolstring(L, idx, out len);
    return p == IntPtr.Zero ? "" : Marshal.PtrToStringAnsi(p);
  }
}
"@
[Environment]::CurrentDirectory = $env:POE2_POB_DIR
[void][PobLua51]::SetDllDirectory($env:POE2_POB_DIR)
$L = [PobLua51]::luaL_newstate()
[PobLua51]::luaL_openlibs($L)
$rc = [PobLua51]::luaL_loadfile($L, $env:POE2_WORKER_LUA)
if ($rc -ne 0) {
  $errObj = @{ ok = $false; event = 'boot_error'; error = 'luaL_loadfile failed' } | ConvertTo-Json -Compress
  [Console]::Out.WriteLine('POB_JSON:' + $errObj)
  [Console]::Out.Flush()
} else {
  $rc2 = [PobLua51]::lua_pcall($L, 0, 0, 0)
  if ($rc2 -ne 0) {
    $errObj = @{ ok = $false; event = 'boot_error'; error = ([PobLua51]::GetStr($L, -1)) } | ConvertTo-Json -Compress
    [Console]::Out.WriteLine('POB_JSON:' + $errObj)
    [Console]::Out.Flush()
  }
}
[PobLua51]::lua_close($L)
`;

      this.buffer = '';
      this.ready = false;
      this.lastError = null;

      let settled = false;
      let child = null;
      const finishBoot = (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(bootTimer);
        if (this._cancelBoot === cancelThisBoot) this._cancelBoot = null;
        if (this.readyPromise === bootPromise) this.readyPromise = null;
        resolve(res);
      };
      const cancelThisBoot = () => {
        finishBoot({ ok: false, cancelled: true, error: 'Calculation cancelled.' });
      };
      this._cancelBoot = cancelThisBoot;

      const bootTimer = setTimeout(() => {
        if (this.proc && child && this.proc !== child) return;
        this.lastError = 'Path of Building 2 headless engine timed out starting';
        if (this.proc === child) this.stop();
        finishBoot({ ok: false, error: this.lastError });
      }, 25000);

      child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psHost],
        {
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          env: {
            ...process.env,
            POE2_POB_DIR: pobDir,
            POE2_HEADLESS_DIR: headlessDir,
            POE2_WORKER_LUA: workerLua,
          },
        }
      );
      this.proc = child;
      const decoder = new StringDecoder('utf8');
      let childBuffer = '';

      child.on('error', (err) => {
        this.lastError = err.message || 'PoB2 worker spawn error';
        if (this.proc === child) {
          this.proc = null;
          this.ready = false;
        }
        finishBoot({ ok: false, error: this.lastError });
      });
      child.stdin.on('error', () => {
        // Handled cleanly via exit/timeout without crashing Electron main process
      });

      child.stdout.on('data', (chunk) => {
        if (this.proc !== child) return;
        childBuffer += decoder.write(chunk);
        let nl;
        while ((nl = childBuffer.indexOf('\n')) !== -1) {
          const line = childBuffer.slice(0, nl).trim();
          childBuffer = childBuffer.slice(nl + 1);
          if (!line.startsWith('POB_JSON:')) continue;
          let msg;
          try {
            msg = JSON.parse(line.slice(9));
          } catch {
            continue;
          }
          if (msg.event === 'ready') {
            this.ready = true;
            this.pobVersion = msg.version || null;
            this._resetIdleTimer();
            finishBoot({ ok: true, pobVersion: this.pobVersion });
            continue;
          }
          if (msg.event === 'boot_error') {
            this.lastError = msg.error || 'PoB2 boot failed';
            finishBoot({ ok: false, error: this.lastError });
            continue;
          }
          if (msg.id != null && this.pending.has(msg.id)) {
            const entry = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            clearTimeout(entry.timer);
            entry.resolve(msg);
          }
        }
      });

      child.stderr.on('data', (chunk) => {
        const s = chunk.toString('utf8').trim();
        if (s) this.lastError = s.slice(0, 300);
      });

      child.on('exit', () => {
        if (this.proc !== child) {
          finishBoot({ ok: false, error: this.lastError || 'PoB2 worker exited' });
          return;
        }
        this.proc = null;
        this.ready = false;
        for (const [reqId, entry] of this.pending) {
          if (entry.child === child) {
            this.pending.delete(reqId);
            clearTimeout(entry.timer);
            entry.resolve({ ok: false, error: this.lastError || 'PoB2 worker exited' });
          }
        }
        finishBoot({ ok: false, error: this.lastError || 'PoB2 worker exited during boot' });
      });
    });
    this.readyPromise = bootPromise;
    return bootPromise;
  }

  sendCommand(payload, timeoutMs = 25000) {
    // Queue commands serially so a 20s SIMULATE_ITEM timeout NEVER starts ticking while queued behind a 45s LAB_REPORT,
    // AND stamp _cancelGen so cancelActive() cancels queued commands cleanly without spawning a fresh PoB2 worker!
    const queuedGen = this._cancelGen;
    const runTask = () => {
      if (queuedGen !== this._cancelGen) {
        return Promise.resolve({ ok: false, cancelled: true, error: 'Calculation cancelled.' });
      }
      return this._execCommandNow(payload, timeoutMs, queuedGen);
    };
    const next = this._serialChain.then(runTask, runTask);
    this._serialChain = next.catch(() => {});
    return next;
  }

  async _execCommandNow(payload, timeoutMs = 25000, queuedGen = this._cancelGen) {
    if (queuedGen !== this._cancelGen) {
      return { ok: false, cancelled: true, error: 'Calculation cancelled.' };
    }
    const started = await this.ensureStarted();
    if (queuedGen !== this._cancelGen) {
      return { ok: false, cancelled: true, error: 'Calculation cancelled.' };
    }
    if (!started.ok) return started;
    if (!this.proc || !this.proc.stdin.writable) {
      return { ok: false, error: 'PoB2 engine stdin not writable' };
    }
    this._resetIdleTimer();
    const id = ++this.reqSeq;
    const req = { ...payload, id };
    const childRef = this.proc;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        if (this.proc === childRef) this.stop();
        resolve({ ok: false, error: `PoB2 calculation timed out (${payload.cmd})` });
      }, timeoutMs);
      this.pending.set(id, { resolve, timer, child: childRef });
      try {
        childRef.stdin.write(`${JSON.stringify(req)}\n`);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve({ ok: false, error: err.message });
      }
    });
  }

  normalizeSkillGroupTargets(list) {
    if (!Array.isArray(list) || !list.length) return undefined;
    const out = [];
    for (const v of list.slice(0, 6)) {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 1) {
        out.push(Math.floor(v));
      } else if (typeof v === 'string' && v.trim()) {
        const asNum = Number(v.trim());
        out.push(Number.isFinite(asNum) && asNum >= 1 && /^\d+$/.test(v.trim()) ? Math.floor(asNum) : v.trim().slice(0, 80));
      }
    }
    return out.length ? out : undefined;
  }

  async loadBuildXml(xml, characterName = '', opts = {}) {
    return this.sendCommand({
      cmd: 'LOAD_XML',
      xml,
      characterName,
      waystoneTier: opts.waystoneTier || 'auto',
      campaignAct: opts.campaignAct ? Number(opts.campaignAct) : undefined,
      liveCharLevel: opts.liveCharLevel ? Number(opts.liveCharLevel) : undefined,
      farmingGoal: opts.farmingGoal || 'balanced',
      selectedSkillGroups: this.normalizeSkillGroupTargets(opts.selectedSkillGroups),
    }, 25000);
  }

  async runLabReport(xml, opts = {}) {
    return this.sendCommand({
      cmd: 'LAB_REPORT',
      xml,
      characterName: opts.characterName || '',
      focusTick: opts.focusTick || 4,
      waystoneTier: opts.waystoneTier || 'auto',
      campaignAct: opts.campaignAct ? Number(opts.campaignAct) : undefined,
      liveCharLevel: opts.liveCharLevel ? Number(opts.liveCharLevel) : undefined,
      farmingGoal: opts.farmingGoal || 'balanced',
      includeAnoints: opts.includeAnoints !== false,
      socketGroupIndex: opts.socketGroupIndex ? Number(opts.socketGroupIndex) : undefined,
      selectedSkillGroups: this.normalizeSkillGroupTargets(opts.selectedSkillGroups),
    }, 55000);
  }

  async simulateItem(xml, { slot = '', itemText = '', characterName = '', waystoneTier = 'auto', campaignAct = undefined, liveCharLevel = undefined, farmingGoal = 'balanced', selectedSkillGroups = null } = {}) {
    return this.sendCommand({
      cmd: 'SIMULATE_ITEM',
      xml,
      slot,
      itemText: sanitizePoe2ItemTextForPob(itemText),
      characterName,
      waystoneTier,
      campaignAct: campaignAct ? Number(campaignAct) : undefined,
      liveCharLevel: liveCharLevel ? Number(liveCharLevel) : undefined,
      farmingGoal,
      selectedSkillGroups: this.normalizeSkillGroupTargets(selectedSkillGroups),
    }, 25000);
  }

  async simulateBundle(xml, { items = [], characterName = '', waystoneTier = 'auto', campaignAct = undefined, liveCharLevel = undefined, farmingGoal = 'balanced', selectedSkillGroups = null } = {}) {
    const cleanItems = (Array.isArray(items) ? items : []).map((it) => ({
      ...it,
      itemText: sanitizePoe2ItemTextForPob(it?.itemText || ''),
    }));
    return this.sendCommand({
      cmd: 'SIMULATE_BUNDLE',
      xml,
      items: cleanItems,
      characterName,
      waystoneTier,
      campaignAct: campaignAct ? Number(campaignAct) : undefined,
      liveCharLevel: liveCharLevel ? Number(liveCharLevel) : undefined,
      farmingGoal,
      selectedSkillGroups: this.normalizeSkillGroupTargets(selectedSkillGroups),
    }, 30000);
  }

  async simulateWhatIf(xml, req = {}) {
    const cleanItems = Array.isArray(req.items)
      ? req.items.slice(0, 6).map((it) => ({
          slot: String(it?.slot || ''),
          itemText: sanitizePoe2ItemTextForPob(it?.itemText || ''),
        })).filter((it) => it.itemText)
      : undefined;
    const res = await this.sendCommand({
      cmd: 'SIMULATE_WHATIF',
      xml,
      addNodeNames: Array.isArray(req.addNodeNames) ? req.addNodeNames.slice(0, 12) : [],
      removeNodeNames: Array.isArray(req.removeNodeNames) ? req.removeNodeNames.slice(0, 12) : [],
      anointNotable: typeof req.anointNotable === 'string' ? req.anointNotable.trim().slice(0, 100) : '',
      slot: req.slot || '',
      itemText: sanitizePoe2ItemTextForPob(req.itemText || ''),
      items: cleanItems && cleanItems.length ? cleanItems : undefined,
      configOverrides: req.configOverrides && typeof req.configOverrides === 'object' ? req.configOverrides : undefined,
      addSupportName: req.addSupportName || '',
      removeSupportName: req.removeSupportName || '',
      gemChanges: Array.isArray(req.gemChanges) ? req.gemChanges.slice(0, 8) : undefined,
      skillGroupIndex: req.skillGroupIndex ? Number(req.skillGroupIndex) : undefined,
      skillGroupName: typeof req.skillGroupName === 'string' ? req.skillGroupName.trim().slice(0, 80) : undefined,
      selectedSkillGroups: this.normalizeSkillGroupTargets(req.selectedSkillGroups),
      exportXml: Boolean(req.exportCode),
      characterName: req.characterName || '',
      waystoneTier: req.waystoneTier || 'auto',
      campaignAct: req.campaignAct ? Number(req.campaignAct) : undefined,
      liveCharLevel: req.liveCharLevel ? Number(req.liveCharLevel) : undefined,
      farmingGoal: req.farmingGoal || 'balanced',
    }, 45000);
    if (res?.needsRestart) {
      this.stop();
    }
    if (res?.ok && res.exportedXml) {
      res.pobShareCode = encodeXmlToPobCode(res.exportedXml);
      delete res.exportedXml;
    }
    return res;
  }

  async queryPobData(xml, req = {}) {
    return this.sendCommand({
      cmd: 'QUERY_POB',
      xml,
      queryType: String(req.queryType || 'stats').toLowerCase(),
      query: typeof req.query === 'string' ? req.query.slice(0, 120) : '',
      limit: Number(req.limit || 15),
      supportOnly: Boolean(req.supportOnly),
      activeOnly: Boolean(req.activeOnly),
      allocatedOnly: Boolean(req.allocatedOnly),
      unallocatedOnly: Boolean(req.unallocatedOnly),
      characterName: req.characterName || '',
      waystoneTier: req.waystoneTier || 'auto',
      campaignAct: req.campaignAct ? Number(req.campaignAct) : undefined,
      liveCharLevel: req.liveCharLevel ? Number(req.liveCharLevel) : undefined,
      farmingGoal: req.farmingGoal || 'balanced',
    }, 35000);
  }

  async exportPoe2Build(xml, req = {}) {
    return this.sendCommand({
      cmd: 'EXPORT_POE2_BUILD',
      xml,
      characterName: req.characterName || '',
      buildName: req.buildName || req.characterName || 'PoE2 Companion Build',
      selectedPassives: Array.isArray(req.selectedPassives) ? req.selectedPassives : [],
      selectedAscendancy: Array.isArray(req.selectedAscendancy) ? req.selectedAscendancy : [],
      selectedSupports: Array.isArray(req.selectedSupports) ? req.selectedSupports : [],
      selectedItems: Array.isArray(req.selectedItems) ? req.selectedItems : [],
    }, 25000);
  }

  stop() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.proc) {
      try {
        if (this.proc.stdin.writable) {
          this.proc.stdin.write('{"id":0,"cmd":"QUIT"}\n');
        }
      } catch {
        // ignore
      }
      const p = this.proc;
      setTimeout(() => {
        try { p.kill(); } catch { /* ignore */ }
      }, 300);
      this.proc = null;
    }
    this.ready = false;
  }
}

module.exports = {
  Pob2HeadlessEngine,
  isValidPob2Dir,
  encodeXmlToPobCode,
  sanitizePoe2ItemTextForPob,
  findPobInstallDir,
  warmPobDiscoveryCache,
  invalidatePobDiscoveryCache,
};

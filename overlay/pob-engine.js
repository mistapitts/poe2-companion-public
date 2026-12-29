const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawn, execFile } = require('child_process');
const { finalPassives } = require('./build-planner-export');
const { USABLE_TEMP_PS } = require('./powershell-temp');
const isPob2BuildXml = xml => require('../hub/pob-parser').isPob2BuildXml(xml);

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
const NEGATIVE_DISCOVERY_TTL_MS = 5000;
const WORKER_EXIT_GRACE_MS = 8000;
const MAX_JOB_BYTES = 2 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const CANCELLED = { ok: false, cancelled: true, error: 'Calculation cancelled.' };

/** Puts what PoB2 could not apply first among the warnings, so nobody takes the numbers for the whole request. */
function withLeftOutWarning(res) {
  const list = (value) => (Array.isArray(value) ? value : []);
  const leftOut = [...list(res?.unapplied), ...list(res?.skippedItems).map((it) => `${it.slot || `Item ${it.index}`} (${it.reason})`)];
  const { isEquipmentLimitWarning }=require('../hub/coach-action-verifier');
  const hasLimit = [res, res?.stats, res?.after, res?.unbuffed, res?.mapping, res?.bossing]
    .some(row=>list(row?.jewelLimitWarning).some(name=>typeof name==='string' && name.trim()));
  const warnings = list(res?.warnings);
  const reportedLimit = warnings.some(isEquipmentLimitWarning);
  if (!leftOut.length && !hasLimit && !reportedLimit) return res;
  // An invalid equipment plan must stay invalid after warning count limits. Do not copy the item's name into the notice.
  const ordered=warnings.filter(line=>!isEquipmentLimitWarning(line));
  if (hasLimit || reportedLimit) ordered.unshift('Jewel or equipment limit exceeded.');
  if (leftOut.length) ordered.unshift('Not included in these numbers: ' + leftOut.join('; '));
  return { ...res, warnings:ordered };
}

function encodeXmlToPobCode(xmlText = '') {
  if (!isPob2BuildXml(xmlText)) return '';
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

let cachedPob2DirResult = { initialized: false, dir: null, customDir: '', expiresAt: 0 };
let cachedRegistryPob2Dirs = [];
let registryScanInFlight = false;

function invalidatePobDiscoveryCache() {
  cachedPob2DirResult = { initialized: false, dir: null, customDir: '', expiresAt: 0 };
  // Keep discovered candidates across installer polls. Each path is validated again.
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
    if (cachedPob2DirResult.dir ? isValidPob2Dir(cachedPob2DirResult.dir) : Date.now() < cachedPob2DirResult.expiresAt) {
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
  cachedPob2DirResult = { initialized: true, dir: null, customDir: cleanCustom, expiresAt: Date.now() + NEGATIVE_DISCOVERY_TTL_MS };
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

const { validCoachWeaponSet, requestedWeaponSet, coachWeaponSlot } = require('./coach-weapon-set');
function weaponSetOption(req) {
  return req.weaponSet && validCoachWeaponSet(req.weaponSet) ? { weaponSet: Number(req.weaponSet) } : {};
}
function requestedSlot(slot, set) {
  return set && coachWeaponSlot(slot, set) || slot;
}
const invalidSet = () => ({ ok: false, error: 'Invalid weapon set. Choose 1, 2 or 3.' });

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
    this._queue = { ended: null }; // every waiting request holds its queue and gets `ended` once that is set
    this.workerRecord = null;
    this.closing = false;
  }

  setCustomDir(dir = '') {
    const next = String(dir || '').trim();
    invalidatePobDiscoveryCache();
    if (next !== this.customDir) {
      this.customDir = next;
      return this.stop();
    }
    return Promise.resolve({ ok: true });
  }

  /** Answers every request that still waits for its turn with `result`. */
  _dropQueue(result) {
    this._queue.ended = result;
    this._queue = { ended: null };
  }

  cancelActive() {
    this._dropQueue(CANCELLED);
    return { ok: true, cancelled: this._endWorker(CANCELLED) };
  }

  /** Ends the worker. The request it was busy with gets `result`; waiting requests start a new worker. */
  _endWorker(result) {
    let hadPending = false;
    for (const [id, entry] of this.pending) {
      hadPending = true;
      this.pending.delete(id);
      clearTimeout(entry.timer);
      entry.resolve({ ...result });
    }
    if (typeof this._cancelBoot === 'function') {
      hadPending = true;
      const cancelBoot = this._cancelBoot;
      this._cancelBoot = null;
      cancelBoot();
    }
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    const record = this.workerRecord;
    if (record && !record.closed && !record.stopping) {
      record.stopping = true;
      hadPending = true;
      // On a busy PC a process with low priority needs seconds even to end.
      try { os.setPriority(record.child.pid, os.constants.priority.PRIORITY_NORMAL); } catch { /* it ends more slowly */ }
      try { record.child.stdin.end('{"id":0,"cmd":"QUIT"}\n'); } catch { /* already closed */ }
      const killTimer = setTimeout(() => {
        if (!record.closed) {
          try { record.child.kill(); } catch { /* exit remains unconfirmed until close */ }
        }
      }, 300);
      record.finished.finally(() => clearTimeout(killTimer));
    }
    this.proc = null;
    this.ready = false;
    this.readyPromise = null;
    return hadPending;
  }

  async _waitForWorkerClose(record = this.workerRecord) {
    if (!record) return { ok: true, workerExited: true, profileRemoved: true };
    let timer;
    try {
      const result = await Promise.race([
        record.finished,
        new Promise(resolve => {
          timer = setTimeout(() => resolve({ ok: false, workerExited: false, profileRemoved: false,
            error: 'Could not confirm that the local PoB2 worker exited.' }), WORKER_EXIT_GRACE_MS);
        }),
      ]);
      return result;
    } finally {
      clearTimeout(timer);
    }
  }

  async cancelActiveAndWait() {
    const record = this.workerRecord;
    const result = this.cancelActive();
    return { ...result, ...await this._waitForWorkerClose(record) };
  }

  getAvailability() {
    if (process.platform !== 'win32') {
      return { available: false, reason: 'Windows only' };
    }
    const pobDir = findPobInstallDir(this.customDir);
    if (!pobDir) {
      return { available: false, reason: 'Path of Building 2 not installed', customDir: this.customDir };
    }
    if (fs.existsSync(path.join(pobDir, 'first.run'))) {
      return { available: false, reason: 'Complete the official PoB2 installation first. Its initial update is not run by the headless worker.', pobDir };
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
    if (this.closing) return { ok: false, cancelled: true, error: 'Local PoB2 engine is closing.' };
    if (this.proc && this.ready) {
      this._resetIdleTimer();
      return { ok: true, pobVersion: this.pobVersion };
    }
    if (this.readyPromise) return this.readyPromise;
    const queue = this._queue;
    if (this.workerRecord && !this.workerRecord.closed) {
      const drained = await this._waitForWorkerClose();
      if (!drained.ok) return drained;
      if (queue.ended || this.closing) return { ...(queue.ended || CANCELLED) };
    }

    const avail = this.getAvailability();
    if (!avail.available) {
      return { ok: false, available: false, error: avail.reason };
    }

    const bootPromise = new Promise((resolve) => {
      const { pobDir, headlessDir } = avail;
      const workerLua = path.join(headlessDir, 'pob_worker.lua');
      const env = {};
      for (const key of ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
        'HOMEDRIVE', 'HOMEPATH', 'ProgramFiles', 'ProgramFiles(x86)']) {
        if (typeof process.env[key] === 'string') env[key] = process.env[key];
      }
      let profile;
      try {
        profile = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-companion-pob-profile-'));
        fs.mkdirSync(path.join(profile, 'Builds'));
        fs.mkdirSync(path.join(profile, 'Path of Building (PoE2)', 'Builds'), { recursive: true });
      } catch {
        if (profile) {
          try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* private scratch only */ }
        }
        resolve({ ok: false, error: 'Could not create the disposable PoB2 profile.' });
        return;
      }
      const removeProfile = () => {
        try {
          fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
          return !fs.existsSync(profile);
        } catch { return false; }
      };

      const psHost = `
$ErrorActionPreference = 'Stop'
try { [System.Diagnostics.Process]::GetCurrentProcess().PriorityClass = [System.Diagnostics.ProcessPriorityClass]::BelowNormal } catch {}
# Without a Local AppData folder PowerShell keeps its module cache in the current folder, which is PoB2's from here on.
if (-not [Environment]::GetFolderPath('LocalApplicationData')) { $env:PSModuleAnalysisCachePath = "$env:POE2_WORKER_PROFILE\\ModuleAnalysisCache" }
${USABLE_TEMP_PS}
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class PobLua51 {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool SetDllDirectory(string lpPathName);
  [DllImport("lua51.dll", CallingConvention = CallingConvention.Cdecl)] public static extern IntPtr luaL_newstate();
  [DllImport("lua51.dll", CallingConvention = CallingConvention.Cdecl)] public static extern void luaL_openlibs(IntPtr L);
  [DllImport("lua51.dll", CallingConvention = CallingConvention.Cdecl)] public static extern int luaL_loadfile(IntPtr L, byte[] filename);
  [DllImport("lua51.dll", CallingConvention = CallingConvention.Cdecl)] public static extern void lua_pushstring(IntPtr L, byte[] s);
  [DllImport("lua51.dll", CallingConvention = CallingConvention.Cdecl)] public static extern int lua_pcall(IntPtr L, int nargs, int nresults, int errfunc);
  [DllImport("lua51.dll", CallingConvention = CallingConvention.Cdecl)] public static extern IntPtr lua_tolstring(IntPtr L, int index, out UIntPtr len);
  [DllImport("lua51.dll", CallingConvention = CallingConvention.Cdecl)] public static extern void lua_close(IntPtr L);
  public static string GetStr(IntPtr L, int idx) {
    UIntPtr len;
    IntPtr p = lua_tolstring(L, idx, out len);
    if (p == IntPtr.Zero) return "";
    byte[] bytes = new byte[len.ToUInt32()];
    Marshal.Copy(p, bytes, 0, bytes.Length);
    return Encoding.UTF8.GetString(bytes);
  }
  // PoB2's lua51.dll reads every path as UTF-8, so Windows ANSI text would miss folders with a letter such as u-umlaut.
  public static byte[] Utf8(string s) { return Encoding.UTF8.GetBytes(s + "\\0"); }
}
"@
[Environment]::CurrentDirectory = $env:POE2_POB_DIR
[void][PobLua51]::SetDllDirectory($env:POE2_POB_DIR)
$L = [PobLua51]::luaL_newstate()
[PobLua51]::luaL_openlibs($L)
$rc = [PobLua51]::luaL_loadfile($L, [PobLua51]::Utf8($env:POE2_WORKER_LUA))
if ($rc -ne 0) {
  $errObj = @{ ok = $false; event = 'boot_error'; error = 'luaL_loadfile failed' } | ConvertTo-Json -Compress
  [Console]::Out.WriteLine('POB_JSON:' + $errObj)
  [Console]::Out.Flush()
} else {
  foreach ($dir in $env:POE2_POB_DIR, $env:POE2_HEADLESS_DIR, $env:POE2_WORKER_PROFILE) { [PobLua51]::lua_pushstring($L, [PobLua51]::Utf8($dir)) }
  $rc2 = [PobLua51]::lua_pcall($L, 3, 0, 0)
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
        resolve(res);
      };
      const cancelThisBoot = () => {
        finishBoot({ ...CANCELLED });
      };
      const failBoot = (error) => {
        this.lastError = error;
        finishBoot({ ok: false, error });
        if (this.proc === child) this._endWorker({ ok: false, error });
      };
      this._cancelBoot = cancelThisBoot;

      const bootTimer = setTimeout(() => {
        if (this.proc && child && this.proc !== child) return;
        failBoot('Path of Building 2 took too long to start. Try again when the PC is less busy.');
      }, 60000);

      try {
        child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psHost],
        {
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          env: {
            ...env,
            TEMP: profile, TMP: profile,
            POE2_POB_DIR: pobDir,
            POE2_HEADLESS_DIR: headlessDir,
            POE2_WORKER_LUA: workerLua,
            POE2_WORKER_PROFILE: profile,
          },
        }
        );
      } catch {
        removeProfile();
        finishBoot({ ok: false, error: 'Could not start local PoB2 worker.' });
        return;
      }
      let resolveClose;
      const record = { child, stopping: false, closed: false,
        finished: new Promise(resolve => { resolveClose = resolve; }) };
      this.workerRecord = record;
      child.once('close', () => {
        record.closed = true;
        const profileRemoved = removeProfile();
        resolveClose({ ok: profileRemoved, workerExited: true, profileRemoved,
          ...(profileRemoved ? {} : { error: 'The temporary PoB2 profile could not be removed.' }) });
      });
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
        if (Buffer.byteLength(childBuffer, 'utf8') > MAX_RESPONSE_BYTES) {
          this.lastError = 'The Path of Building 2 result was too large.';
          this._endWorker({ ok: false, error: this.lastError });
          return;
        }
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
            failBoot(msg.error || 'Path of Building 2 could not be started.');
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
        if (this.proc !== child) return;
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
        if (this.idleTimer) clearTimeout(this.idleTimer);
        this.idleTimer = null;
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
    const result = await bootPromise;
    if (this.readyPromise === bootPromise) this.readyPromise = null;
    return result;
  }

  sendCommand(payload, timeoutMs = 25000) {
    if (this.closing) return Promise.resolve({ ok: false, cancelled: true, error: 'Local PoB2 engine is closing.' });
    if (payload.cmd !== 'PING' && !isPob2BuildXml(payload.xml)) {
      return Promise.resolve({ ok: false, error: 'A valid PoE2 build XML is required for this calculation.' });
    }
    if (Buffer.byteLength(JSON.stringify({ ...payload, id: Number.MAX_SAFE_INTEGER }) + '\n', 'utf8') > MAX_JOB_BYTES) {
      return Promise.resolve({ ok: false, error: 'The PoB2 calculation exceeds the 2 MiB request limit.' });
    }
    // Queue commands serially so a 20s SIMULATE_ITEM timeout NEVER starts ticking while queued behind a 45s LAB_REPORT,
    // AND remember the queue so cancelActive() cancels queued commands cleanly without spawning a fresh PoB2 worker!
    const queue = this._queue;
    const runTask = () => this._execCommandNow(payload, timeoutMs, queue);
    const next = this._serialChain.then(runTask, runTask);
    this._serialChain = next.catch(() => {});
    return next;
  }

  async _execCommandNow(payload, timeoutMs, queue) {
    if (queue.ended) return { ...queue.ended };
    const started = await this.ensureStarted();
    if (queue.ended) return { ...queue.ended };
    if (!started.ok) {
      // The requests behind this one would only wait for the same failure.
      this._dropQueue(started);
      return started;
    }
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
        const record = this.workerRecord;
        const error = 'The Path of Building 2 calculation took too long and was stopped.';
        if (this.proc === childRef) this._endWorker({ ok: false, error });
        this._waitForWorkerClose(record).then(drained => resolve({ ...drained, ok: false, error }));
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

  /** The numbers and names of the skills to calculate. The worker says which of them it cannot use. */
  normalizeSkillGroupTargets(selected) {
    const out = [selected].flat()
      .map((entry) => String(entry ?? '').trim().slice(0, 512))
      .filter(Boolean)
      .map((entry) => (/^\d+$/.test(entry) ? Number(entry) : entry));
    return out.length ? out : undefined;
  }

  async loadBuildXml(xml, characterName = '', opts = {}) {
    return withLeftOutWarning(await this.sendCommand({
      cmd: 'LOAD_XML',
      xml,
      characterName,
      waystoneTier: opts.waystoneTier || 'auto',
      campaignAct: opts.campaignAct ? Number(opts.campaignAct) : undefined,
      liveCharLevel: opts.liveCharLevel ? Number(opts.liveCharLevel) : undefined,
      farmingGoal: opts.farmingGoal || 'balanced',
      selectedSkillGroups: this.normalizeSkillGroupTargets(opts.selectedSkillGroups),
    }, 25000));
  }

  async runSynergyScan(xml, opts = {}) {
    const group = opts.socketGroupIndex;
    if (group !== undefined && (!Number.isSafeInteger(group) || group < 1 || group > 100)) {
      return { ok: false, error: 'The selected skill group is not available.' };
    }
    const scan = await this.sendCommand({
      cmd: 'COACH_SYNERGY_SCAN', xml, characterName: opts.characterName || '',
      slimMode: opts.slimMode === true, socketGroupIndex: group,
      selectedSkillGroups: this.normalizeSkillGroupTargets(opts.selectedSkillGroups),
      ...weaponSetOption(opts),
      farmingGoal: opts.farmingGoal, waystoneTier: opts.waystoneTier,
      campaignAct: opts.campaignAct, liveCharLevel: opts.liveCharLevel,
      resistancePenalty: opts.endgameResPenalty === true ? -60 : undefined,
    }, opts.slimMode === true ? 15000 : 20000);
    const { compactCoachScan } = require('../hub/coach-scan-receipt');
    return compactCoachScan({ ...scan, character: scan?.character || opts.characterName });
  }

  async runLabReport(xml, opts = {}) {
    return withLeftOutWarning(await this.sendCommand({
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
    }, 55000));
  }

  async simulateItem(xml, { weaponSet, slot = '', itemText = '', characterName = '', focusTick = undefined, waystoneTier = 'auto', campaignAct = undefined, liveCharLevel = undefined, farmingGoal = 'balanced', selectedSkillGroups = null } = {}) {
    if (!validCoachWeaponSet(weaponSet)) return invalidSet();
    return withLeftOutWarning(await this.sendCommand({
      cmd: 'SIMULATE_ITEM',
      ...weaponSetOption({ weaponSet }),
      xml,
      slot: requestedSlot(slot, weaponSet),
      itemText: sanitizePoe2ItemTextForPob(itemText),
      characterName,
      focusTick,
      waystoneTier,
      campaignAct: campaignAct ? Number(campaignAct) : undefined,
      liveCharLevel: liveCharLevel ? Number(liveCharLevel) : undefined,
      farmingGoal,
      selectedSkillGroups: this.normalizeSkillGroupTargets(selectedSkillGroups),
    }, 25000));
  }

  async simulateBundle(xml, { weaponSet, items = [], characterName = '', focusTick = undefined, waystoneTier = 'auto', campaignAct = undefined, liveCharLevel = undefined, farmingGoal = 'balanced', selectedSkillGroups = null } = {}) {
    weaponSet=requestedWeaponSet({weaponSet,items});
    if (weaponSet===null) return invalidSet();
    const cleanItems = [items || []].flat().map((it) => ({
      ...it,
      ...(it?.slot ? { slot: requestedSlot(it.slot, weaponSet) } : {}),
      itemText: sanitizePoe2ItemTextForPob(it?.itemText || ''),
    }));
    const emptyAt = cleanItems.findIndex((it) => !it.itemText);
    if (emptyAt >= 0) return { ok: false, error: `Item ${emptyAt + 1} has no item text.` };
    const res = await this.sendCommand({
      cmd: 'SIMULATE_BUNDLE',
      ...weaponSetOption({ weaponSet }),
      xml,
      items: cleanItems,
      characterName,
      focusTick,
      waystoneTier,
      campaignAct: campaignAct ? Number(campaignAct) : undefined,
      liveCharLevel: liveCharLevel ? Number(liveCharLevel) : undefined,
      farmingGoal,
      selectedSkillGroups: this.normalizeSkillGroupTargets(selectedSkillGroups),
    }, 30000);
    return withLeftOutWarning(res);
  }

  async simulateWhatIf(xml, request = {}) {
    const { findSimProblem, normalizeGemChange, withLists } = require('../hub/coach-sim-schema');
    // Leaving out a change that cannot be used would return numbers for something nobody asked about.
    const problem = findSimProblem(request);
    if (problem) return { ok: false, error: problem };
    const req = withLists(request);
    const cleanItem = (it) => ({ slot: requestedSlot(String(it?.slot || ''), req.weaponSet), itemText: sanitizePoe2ItemTextForPob(it?.itemText || '') });
    const items = (req.items || []).map(cleanItem);
    const emptyAt = items.findIndex((it) => !it.itemText);
    if (emptyAt >= 0) return { ok: false, error: `Item ${emptyAt + 1} has no item text.` };
    // The worker looks at the single item only when there is no list.
    if (items.length && req.itemText) items.push(cleanItem(req));
    const gemChanges = (req.gemChanges || []).map(normalizeGemChange);
    const res = await this.sendCommand({
      cmd: 'SIMULATE_WHATIF',
      ...weaponSetOption(req),
      xml,
      addNodeNames: (req.addNodeNames || []).filter((name) => name.trim()),
      removeNodeNames: (req.removeNodeNames || []).filter((name) => name.trim()),
      anointNotable: typeof req.anointNotable === 'string' ? req.anointNotable.trim().slice(0, 100) : '',
      slot: requestedSlot(req.slot || '', req.weaponSet),
      itemText: sanitizePoe2ItemTextForPob(req.itemText || ''),
      items: items.length ? items : undefined,
      configOverrides: req.configOverrides && typeof req.configOverrides === 'object' ? req.configOverrides : undefined,
      addSupportName: req.addSupportName || '',
      removeSupportName: req.removeSupportName || '',
      gemChanges: gemChanges.length ? gemChanges : undefined,
      skillGroupIndex: Number(req.skillGroupIndex) || undefined,
      skillGroupName: typeof req.skillGroupName === 'string' ? req.skillGroupName.trim().slice(0, 512) : undefined,
      selectedSkillGroups: this.normalizeSkillGroupTargets(req.selectedSkillGroups),
      exportXml: Boolean(req.exportCode || req.exportXml),
      characterName: req.characterName || '',
      focusTick: req.focusTick,
      waystoneTier: req.waystoneTier || 'auto',
      campaignAct: req.campaignAct ? Number(req.campaignAct) : undefined,
      liveCharLevel: req.liveCharLevel ? Number(req.liveCharLevel) : undefined,
      farmingGoal: req.farmingGoal || 'balanced',
    }, 45000);
    if (res?.ok && res.exportedXml) {
      res.pobShareCode = encodeXmlToPobCode(res.exportedXml);
      if (!req.exportXml) delete res.exportedXml;
    }
    return withLeftOutWarning(res);
  }

  async queryPobData(xml, req = {}) {
    if (!validCoachWeaponSet(req.weaponSet)) return invalidSet();
    const { normalizeQueryType, QUERY_TYPES } = require('../hub/coach-sim-schema');
    const queryType = normalizeQueryType(req.queryType || 'stats');
    if (!queryType) return { ok: false, error: `Unknown queryType. Use ${QUERY_TYPES.join(', ')}.` };
    return this.sendCommand({
      cmd: 'QUERY_POB',
      xml,
      queryType,
      query: typeof req.query === 'string' ? req.query.slice(0, 120) : '',
      limit: Number(req.limit || 15),
      supportOnly: Boolean(req.supportOnly),
      activeOnly: Boolean(req.activeOnly),
      allocatedOnly: Boolean(req.allocatedOnly),
      unallocatedOnly: Boolean(req.unallocatedOnly),
      selectedSkillGroups: this.normalizeSkillGroupTargets(req.selectedSkillGroups),
      ...(typeof req.exactSkill === 'string' && req.exactSkill.length <= 100 ? { exactSkill: req.exactSkill } : {}),
      ...weaponSetOption(req),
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
      destinationTree: req.destinationTree && { ...req.destinationTree, passives: finalPassives(req.destinationTree.passives) },
      xml,
      characterName: req.characterName || '',
      buildName: req.buildName || req.characterName || 'PoE2 Companion Build',
      selectedPassives: Array.isArray(req.selectedPassives) ? req.selectedPassives : [],
      selectedAscendancy: Array.isArray(req.selectedAscendancy) ? req.selectedAscendancy : [],
      selectedSupports: Array.isArray(req.selectedSupports) ? req.selectedSupports : [],
      selectedItems: Array.isArray(req.selectedItems) ? req.selectedItems : [],
      selectedRespecs: Array.isArray(req.selectedRespecs) ? req.selectedRespecs : [],
      selectedAnoints: Array.isArray(req.selectedAnoints) ? req.selectedAnoints : [],
    }, 25000);
  }

  stop() {
    return this.cancelActiveAndWait();
  }

  close() {
    this.closing = true;
    return this.cancelActiveAndWait();
  }

  // Quitting was called off.
  reopen() {
    this.closing = false;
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

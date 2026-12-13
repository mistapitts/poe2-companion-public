const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { spawn } = require('child_process');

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

function findPobInstallDir(customDir = '') {
  const candidates = [
    customDir ? String(customDir).trim() : '',
    path.join(process.env.APPDATA || '', 'Path of Building Community (PoE2)'),
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Path of Building Community (PoE2)'),
    path.join(process.env.LOCALAPPDATA || '', 'Path of Building Community (PoE2)'),
    'C:\\Program Files\\Path of Building Community (PoE2)',
  ].filter(Boolean);
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'lua51.dll')) && fs.existsSync(path.join(dir, 'Launch.lua'))) {
      return dir;
    }
  }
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
  }

  setCustomDir(dir = '') {
    const next = String(dir || '').trim();
    if (next !== this.customDir) {
      this.customDir = next;
      this.stop();
    }
  }

  cancelActive() {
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

  async sendCommand(payload, timeoutMs = 25000) {
    const started = await this.ensureStarted();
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
        // Retire wedged worker so next call starts clean instead of accumulating stuck native work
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

  async loadBuildXml(xml, characterName = '', opts = {}) {
    return this.sendCommand({
      cmd: 'LOAD_XML',
      xml,
      characterName,
      waystoneTier: opts.waystoneTier || 'auto',
      farmingGoal: opts.farmingGoal || 'balanced',
    }, 20000);
  }

  async runLabReport(xml, opts = {}) {
    return this.sendCommand({
      cmd: 'LAB_REPORT',
      xml,
      characterName: opts.characterName || '',
      focusTick: opts.focusTick || 4,
      waystoneTier: opts.waystoneTier || 'auto',
      farmingGoal: opts.farmingGoal || 'balanced',
      includeAnoints: opts.includeAnoints !== false,
    }, 45000);
  }

  async simulateItem(xml, { slot = '', itemText = '', characterName = '', waystoneTier = 'auto', farmingGoal = 'balanced' } = {}) {
    return this.sendCommand({
      cmd: 'SIMULATE_ITEM',
      xml,
      slot,
      itemText,
      characterName,
      waystoneTier,
      farmingGoal,
    }, 20000);
  }

  async simulateBundle(xml, { items = [], characterName = '', waystoneTier = 'auto', farmingGoal = 'balanced' } = {}) {
    return this.sendCommand({
      cmd: 'SIMULATE_BUNDLE',
      xml,
      items,
      characterName,
      waystoneTier,
      farmingGoal,
    }, 25000);
  }

  async simulateWhatIf(xml, req = {}) {
    const res = await this.sendCommand({
      cmd: 'SIMULATE_WHATIF',
      xml,
      addNodeNames: req.addNodeNames || [],
      removeNodeNames: req.removeNodeNames || [],
      slot: req.slot || '',
      itemText: req.itemText || '',
      exportXml: Boolean(req.exportCode),
      characterName: req.characterName || '',
      waystoneTier: req.waystoneTier || 'auto',
      farmingGoal: req.farmingGoal || 'balanced',
    }, 25000);
    if (res?.ok && res.exportedXml) {
      res.pobShareCode = encodeXmlToPobCode(res.exportedXml);
      delete res.exportedXml;
    }
    return res;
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
  encodeXmlToPobCode,
  findPobInstallDir,
};

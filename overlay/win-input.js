const { TRADE_TITLE_RE } = require('./trade-title');
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { StringDecoder } = require('string_decoder');
const { USABLE_TEMP_PS } = require('./powershell-temp');

function isVirtualAsarPath(targetPath) {
  return /(?:^|[\\/])[^\\/]+\.asar(?:[\\/]|$)/i.test(String(targetPath || ''));
}

function resolveNativeHelperPath() {
  const candidates = [];
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'app.asar.unpacked', 'overlay', 'win-helper', 'poe2-win-helper.exe'));
  }
  const unpackedSibling = __dirname.replace(/app\.asar([\\/]|$)/i, 'app.asar.unpacked$1');
  candidates.push(path.join(unpackedSibling, 'win-helper', 'poe2-win-helper.exe'));
  candidates.push(path.join(__dirname, 'win-helper', 'poe2-win-helper.exe'));

  for (const c of candidates) {
    if (!c || isVirtualAsarPath(c)) continue;
    try {
      if (fs.existsSync(c)) return c;
    } catch {
      // ignore
    }
  }
  return null;
}

// After its input closes, the helper may still need about 1.2 s to finish a chat line, 0.5 s before it
// restores the clipboard, 2 s of restore attempts and 4 s of further recovery. Ending it sooner could
// destroy the only copy of what the player had on the clipboard.
const CLIPBOARD_RECOVERY_WAIT_MS = 9000;
// Same limit as FocusBudgetMs in Poe2WinHelper.cs. The PowerShell fallback handles one command after the other
// and cannot tell how long one has waited, so it is told when a focus command is too old.
const focusDeadline = () => String(Date.now() + 600);
// The local hub accepts screenshots up to this size.
const MAX_FRAME_BYTES = 5 * 1024 * 1024;
// A native helper that stops this often within a minute of starting is replaced by the PowerShell fallback for a while.
const MAX_QUICK_EXITS = 3;
const QUICK_EXIT_MS = 60 * 1000;

function isForegroundIdentity(value) {
  return /^\d+:\d+$/.test(String(value || '').trim());
}

function parseOcrLineDetails(encoded) {
  const decoded = Buffer.from(encoded, 'base64').toString('utf8');
  if (decoded.length > 20000) return null;
  const lines = decoded.split('\n').map(line => {
    const tab = line.indexOf('\t');
    if (tab === -1) return null;
    const text = line.slice(tab + 1).trim();
    const coordinates = line.slice(0, tab);
    if (!text) return null;
    if (coordinates === '-') return { text, bounds: null };
    if (!/^\d{1,4},\d{1,4},\d{1,4},\d{1,4}$/.test(coordinates)) return null;
    const [x, y, width, height] = coordinates.split(',').map(Number);
    if (!width || !height || x + width > 7680 || y + height > 4320) return null;
    return { text, bounds: { x, y, width, height } };
  });
  if (!lines.length || lines.length > 180 || lines.some(line => !line)) return null;
  return { text: lines.map(line => line.text).join('\n'), lines };
}

/**
 * Lightweight persistent Windows helper bridge for native window inspection,
 * offline WinRT OCR pause-screen detection, trade popup management, and
 * GGG-legal single-action macros (Ctrl+C copy, /hideout, /remaining).
 * Uses the signed native C# helper (poe2-win-helper.exe) when present, with
 * an automatic PowerShell fallback for unbuilt dev checkouts.
 */
class WindowsInputBridge {
  constructor({ spawnImpl = null, resolveNativeHelperPathImpl = null } = {}) {
    this._spawnImpl = typeof spawnImpl === 'function' ? spawnImpl : spawn;
    this._resolveNativeHelperPath = typeof resolveNativeHelperPathImpl === 'function' ? resolveNativeHelperPathImpl : resolveNativeHelperPath;
    this.proc = null;
    this.pending = new Map();
    this.reqSeq = 0;
    this.buffer = '';
    this.decoder = new StringDecoder('utf8');
    this.ready = false;
    this.usingNativeHelper = false;
    this.nativeFailed = false;
    this._poe2KeyListeners = new Set();
    this._foregroundWatchLostListeners = new Set();
    this._foregroundChangedListeners = new Set();
    this._activeForegroundKey = '';
    this._quickNativeExits = 0;
    // The last look at the game found that it runs as administrator, where Windows drops our key presses.
    this.gameRunsAsAdmin = false;
    // Only the native helper can read items and press keys, and it is not the one that answered.
    this.isNativeHelperMissing = false;
    this._shuttingDown = false;
    // While a chat command is being sent, it is on the clipboard instead of what the player copied.
    // It can stay there for longer when another program blocks the clipboard.
    this.isBorrowingClipboard = false;
    this.clipboardLoans = 0;
    this.lentText = '';
    // The helper may still be holding the player's clipboard content (its last restore did not finish).
    this._clipboardAtRisk = false;
    this._clipboardLost = false;
    this._clipboardLostListeners = new Set();
  }

  // The helper stopped on its own while it still had the player's clipboard content to put back.
  onClipboardLost(cb) {
    if (typeof cb === 'function') this._clipboardLostListeners.add(cb);
    return () => this._clipboardLostListeners.delete(cb);
  }

  onForegroundWatchLost(cb) {
    if (typeof cb === 'function') this._foregroundWatchLostListeners.add(cb);
    return () => this._foregroundWatchLostListeners.delete(cb);
  }

  // Another window came to the front (native helper only; the fallback cannot tell).
  onForegroundChanged(cb) {
    if (typeof cb === 'function') this._foregroundChangedListeners.add(cb);
    return () => this._foregroundChangedListeners.delete(cb);
  }

  _emitForegroundWatchLost(reason = '') {
    for (const fn of this._foregroundWatchLostListeners) {
      try { fn(reason); } catch { /* ignore */ }
    }
  }

  isUsingNativeHelper() {
    return this.usingNativeHelper;
  }

  start() {
    if (process.platform !== 'win32' || this.proc || this._shuttingDown) return;
    this.buffer = '';
    this.decoder = new StringDecoder('utf8');

    const nativeExe = (this.nativeFailed && Date.now() < (this.nativeRetryAfter || 0)) ? null : this._resolveNativeHelperPath();
    this.usingNativeHelper = false;
    if (nativeExe) {
      this.nativeFailed = false;
      try {
        this.proc = this._spawnImpl(nativeExe, [], {
          stdio: ['pipe', 'pipe', 'ignore'],
          windowsHide: true,
        });
        this.usingNativeHelper = true;
      } catch {
        // Windows refuses a blocked or damaged program at once ("spawn UNKNOWN"), without an 'error' event.
        this.nativeFailed = true;
        this.nativeRetryAfter = Date.now() + 60_000;
      }
    }
    if (!this.proc) this._startPowerShellFallback();

    if (!this.proc) return;

    this.legacyFocus = !this.usingNativeHelper;
    const spawnedProc = this.proc;
    const spawnedAt = Date.now();
    const wasNative = this.usingNativeHelper;
    const myGen = (this._procGen = (this._procGen || 0) + 1);
    const isCurrentProc = () => this.proc === spawnedProc && this._procGen === myGen;
    const settleOwnedPending = (reason) => {
      for (const [idStr, entry] of [...this.pending.entries()]) {
        if (entry.proc === spawnedProc) {
          this.pending.delete(idStr);
          clearTimeout(entry.timer);
          entry.resolve({ ok: false, value: reason });
        }
      }
    };
    spawnedProc.stdin.on('error', () => {});
    if (wasNative && this.focusSession) this.setInteractiveSession(this.focusSession, false);
    spawnedProc.on('error', (err) => {
      const isCurrent = isCurrentProc();
      settleOwnedPending('helper error');
      if (!isCurrent) return;
      this.proc = null;
      if (wasNative) {
        this.nativeFailed = true;
        // Transient spawn failures cool down for 15s instead of permanently disabling native F2 recovery for the whole session!
        this.nativeRetryAfter = err?.code === 'ENOENT' ? Number.MAX_SAFE_INTEGER : (Date.now() + 15000);
        this.usingNativeHelper = false;
      }
      if (this._activeForegroundKey) this._emitForegroundWatchLost('helper-error');
    });

    spawnedProc.stdout.on('data', (chunk) => {
      // Ignore stale output from a retired/replaced helper process so events like F2 never double-fire!
      if (!isCurrentProc()) return;
      this.buffer += this.decoder.write(chunk);
      let idx;
      while ((idx = this.buffer.indexOf('\n')) !== -1) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        const [status, idStr, ...rest] = line.split('|');
        if (status === 'EVENT') {
          const [keyName = '', identity = ''] = rest;
          if (idStr === 'FOREGROUND' && !this._shuttingDown) {
            for (const fn of this._foregroundChangedListeners) {
              try { fn(keyName); } catch { /* ignore */ }
            }
          }
          if (idStr === 'POE2_KEY' && !this._shuttingDown && keyName && /^\d+:\d+$/.test(identity)) {
            for (const fn of this._poe2KeyListeners) {
              try { fn({ key: keyName, identity }); } catch { /* ignore */ }
            }
          }
          continue;
        }
        const entry = this.pending.get(idStr);
        if (entry && (!entry.proc || entry.proc === spawnedProc)) {
          this.pending.delete(idStr);
          clearTimeout(entry.timer);
          entry.resolve({ ok: status === 'OK', value: rest.join('|') });
        }
      }
    });

    spawnedProc.on('exit', (code) => {
      const isCurrent = isCurrentProc();
      if (wasNative && code !== 0) this._noteClipboardLost();
      settleOwnedPending('bridge exited');
      if (!isCurrent) return;
      this.proc = null;
      this.usingNativeHelper = false;
      if (wasNative && !this._shuttingDown) this._noteNativeExit(Date.now() - spawnedAt);
      if (this._activeForegroundKey) this._emitForegroundWatchLost('helper-exited');
    });

    this.ready = true;
    if (this.usingNativeHelper && this._activeForegroundKey) {
      this._send('WATCH_POE2_KEY', this._activeForegroundKey, 1200)
        .then((res) => {
          if (!isCurrentProc()) return;
          if (!res?.ok) this._emitForegroundWatchLost(res?.value || 'reregister-failed');
        })
        .catch(() => {
          if (!isCurrentProc()) return;
          this._emitForegroundWatchLost('reregister-error');
        });
    } else if (!this.usingNativeHelper && this._activeForegroundKey) {
      this._emitForegroundWatchLost('native-helper-unavailable');
    }
  }

  // Nobody asked the native helper to stop. If it keeps doing so, the fallback takes over and the native one is
  // tried again after 1, 2, 4 ... up to 15 minutes.
  _noteNativeExit(livedMs) {
    this._quickNativeExits = livedMs < QUICK_EXIT_MS ? this._quickNativeExits + 1 : 1;
    if (this._quickNativeExits < MAX_QUICK_EXITS) return;
    this.nativeFailed = true;
    this.nativeRetryAfter = Date.now() + Math.min(15 * 60_000, 60_000 * 2 ** (this._quickNativeExits - MAX_QUICK_EXITS));
  }

  _noteClipboardLost() {
    if (this.isBorrowingClipboard || this._clipboardAtRisk) {
      if (this._shuttingDown) {
        this._clipboardLost = true;
      } else if (!this.isBorrowingClipboard) {
        // A chat command that is still waiting reports this in its own result.
        for (const fn of this._clipboardLostListeners) {
          try { fn(); } catch { /* ignore */ }
        }
      }
    }
    this._clipboardAtRisk = false;
  }

  _startPowerShellFallback() {
    const psScript = `
${USABLE_TEMP_PS}
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName Microsoft.VisualBasic
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class WinUser32 {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
}
"@
$script:ocrReady = $false
$script:ocrEngine = $null
$script:asTaskGeneric = $null

function Ensure-WinRtOcr {
  if ($script:ocrReady) { return ($null -ne $script:ocrEngine) }
  $script:ocrReady = $true
  try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
    $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime]
    $null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType=WindowsRuntime]
    $null = [Windows.Storage.StorageFile, Windows.Foundation, ContentType=WindowsRuntime]
    $null = [Windows.Storage.FileAccessMode, Windows.Foundation, ContentType=WindowsRuntime]
    $null = [Windows.Storage.Streams.IRandomAccessStream, Windows.Foundation, ContentType=WindowsRuntime]
    $script:asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
    })[0]
    $script:ocrEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  } catch {
    $script:ocrEngine = $null
  }
  return ($null -ne $script:ocrEngine)
}

function Await-WinRt($op, $resultType) {
  $task = $script:asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($op))
  $task.Wait() | Out-Null
  return $task.Result
}

# PoE 1 and its Path of Building have nearly the same names as the PoE 2 ones.
function Find-Poe2 {
  Get-Process | Where-Object { $_.ProcessName -match '^PathOfExile' -and $_.MainWindowTitle -eq 'Path of Exile 2' } | Select-Object -First 1
}
function Find-Pob2 {
  # With two of them open, the player works in the one in front.
  $inFront = [WinUser32]::GetForegroundWindow()
  Get-Process | Where-Object { ($_.ProcessName -match '^Path of Building.*PoE ?2' -or $_.MainWindowTitle -match 'Path of Building [(]PoE2[)]') -and $_.MainWindowHandle -ne [IntPtr]::Zero } |
    Sort-Object { $_.MainWindowHandle -ne $inFront } | Select-Object -First 1
}

[Console]::InputEncoding = [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $parts = $line.Split('|', 3)
  $reqId = $parts[0]
  $cmd = if ($parts.Length -gt 1) { $parts[1] } else { '' }
  $arg = if ($parts.Length -gt 2) { $parts[2] } else { '' }
  $reply = { param($st, $val) [Console]::Out.WriteLine($st + "|" + $reqId + "|" + $val) }
  try {
    if ($cmd -like 'FOCUS_*' -and [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge [long]$arg) {
      # It waited behind a slow command. The player may be doing something else by now.
      & $reply 'OK' 'stale'
    } elseif ($cmd -eq 'TITLE') {
      $h = [WinUser32]::GetForegroundWindow()
      $sb = New-Object System.Text.StringBuilder 256
      [void][WinUser32]::GetWindowText($h, $sb, 256)
      & $reply 'OK' $sb.ToString()
    } elseif ($cmd -eq 'POE_RUNNING') {
      & $reply 'OK' $(if (Find-Poe2) { '1' } else { '0' })
    } elseif ($cmd -eq 'POE_PATH') {
      $p = Find-Poe2
      if (-not ($p -and $p.Path)) { $p = Get-Process | Where-Object { $_.ProcessName -match '^PathOfExile' -and $_.Path -match 'Path of Exile 2' } | Select-Object -First 1 }
      & $reply 'OK' $(if ($p) { $p.Path } else { '' })
    } elseif ($cmd -eq 'FOCUS_POE') {
      $p = Find-Poe2
      if ($p) {
        try { [void][WinUser32]::SetForegroundWindow($p.MainWindowHandle) } catch {}
        try { [Microsoft.VisualBasic.Interaction]::AppActivate($p.Id) } catch {}
        & $reply 'OK' 'focused'
      } else {
        & $reply 'OK' 'not-found'
      }
    } elseif ($cmd -eq 'POB_WINDOW') {
      $p = Find-Pob2
      if ($p) {
        $rect = New-Object WinUser32+RECT
        $okRect = [WinUser32]::GetWindowRect($p.MainWindowHandle, [ref]$rect)
        $min = [WinUser32]::IsIconic($p.MainWindowHandle)
        $fg = [WinUser32]::GetForegroundWindow()
        $isFg = ($fg -eq $p.MainWindowHandle)
        if ($okRect -and -not $min) {
          $w = [Math]::Max(300, $rect.Right - $rect.Left)
          $h = [Math]::Max(200, $rect.Bottom - $rect.Top)
          & $reply 'OK' ("{0},{1},{2},{3},{4}" -f $rect.Left, $rect.Top, $w, $h, $(if ($isFg) { '1' } else { '0' }))
        } else {
          & $reply 'OK' 'minimized'
        }
      } else {
        & $reply 'OK' 'not-found'
      }
    } elseif ($cmd -eq 'FOCUS_POB') {
      $p = Find-Pob2
      if ($p) {
        if ([WinUser32]::IsIconic($p.MainWindowHandle)) { [void][WinUser32]::ShowWindowAsync($p.MainWindowHandle, 9) }
        try { [void][WinUser32]::SetForegroundWindow($p.MainWindowHandle) } catch {}
        try { [Microsoft.VisualBasic.Interaction]::AppActivate($p.Id) } catch {}
        & $reply 'OK' 'focused'
      } else {
        & $reply 'OK' 'not-found'
      }
    } elseif ($cmd -eq 'OCR_FILE') {
      if (-not (Test-Path -LiteralPath $arg)) {
        & $reply 'OK' 'OCR_ERROR'
      } elseif (-not (Ensure-WinRtOcr)) {
        & $reply 'OK' 'OCR_UNAVAILABLE'
      } else {
        $sf = Await-WinRt ([Windows.Storage.StorageFile]::GetFileFromPathAsync($arg)) ([Windows.Storage.StorageFile])
        $stream = Await-WinRt ($sf.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
        try {
          $dec = Await-WinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
          $sbmp = Await-WinRt ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
          try {
            $res = Await-WinRt ($script:ocrEngine.RecognizeAsync($sbmp)) ([Windows.Media.Ocr.OcrResult])
            $lineTexts = @()
            if ($res.Lines) {
              foreach ($ln in $res.Lines) {
                $t = ($ln.Text -replace '[\r\n]+', ' ').Trim()
                if ($t) { $lineTexts += $t }
              }
            }
            $joined = if ($lineTexts.Count -gt 0) { $lineTexts -join ([string][char]10) } else { ([string]$res.Text).Trim() }
            $outVal = if ($joined) { 'B64:' + [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($joined)) } else { '' }
            & $reply 'OK' $outVal
          } finally {
            if ($sbmp) { $sbmp.Dispose() }
          }
        } finally {
          if ($stream) { $stream.Dispose() }
        }
      }
    } elseif ($cmd -eq 'CLIP_SEQ') {
      & $reply 'OK' ([WinUser32]::GetClipboardSequenceNumber().ToString())
    } elseif ($cmd -eq 'IS_SNIP_ACTIVE') {
      $snip = Get-Process -Name 'ScreenClippingHost', 'SnippingTool', 'ScreenSketch' -ErrorAction SilentlyContinue | Where-Object {
        $_.MainWindowHandle -ne 0 -and ($_.ProcessName -eq 'ScreenClippingHost' -or $_.MainWindowTitle -match '^(Snipping Tool Overlay|Screen Snipping|Screen Clipping)$')
      } | Select-Object -First 1
      & $reply 'OK' $(if ($snip) { '1' } else { '0' })
    } elseif ($cmd -in @('POE_FOREGROUND_ID', 'COPY_ITEM', 'COPY', 'PAUSE', 'CHAT')) {
      # Native-only: the fallback cannot verify and bind the exact PoE2 HWND.
      & $reply 'ERR' 'verified-native-helper-required'
    } else {
      & $reply 'ERR' 'unknown'
    }
  } catch {
    & $reply 'ERR' ($_.Exception.Message -replace '[\\r\\n]+', ' ')
  }
  [Console]::Out.Flush()
}
`;

    this.proc = this._spawnImpl(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }
    );
  }

  _shouldUpgradeToNative() {
    if (this.usingNativeHelper) return false;
    if (this.nativeFailed && Date.now() < (this.nativeRetryAfter || 0)) return false;
    // Never kill a working PowerShell fallback unless the native helper binary actually exists on disk!
    return Boolean(this._resolveNativeHelperPath());
  }

  _send(cmd, arg = '', timeoutMs = 1500) {
    if (process.platform !== 'win32') {
      return Promise.resolve({ ok: false, value: 'non-windows' });
    }
    if (this._shuttingDown) {
      return Promise.resolve({ ok: false, value: 'shutting-down' });
    }
    if (!this.proc || this._shouldUpgradeToNative()) {
      if (this.proc && !this.usingNativeHelper) {
        const oldProc = this.proc;
        this.proc = null;
        try { oldProc.kill(); } catch { /* ignore */ }
      }
      this.start();
    }
    const activeProc = this.proc;
    if (!activeProc) {
      return Promise.resolve({ ok: false, value: 'bridge-unavailable' });
    }
    const idStr = String(++this.reqSeq);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(idStr);
        resolve({ ok: false, value: 'timeout' });
      }, timeoutMs);
      this.pending.set(idStr, { resolve, timer, proc: activeProc });
      try {
        const cleanCmd = String(cmd || '').replace(/[\r\n|]+/g, '').trim();
        const cleanArg = String(arg || '').replace(/[\r\n]+/g, ' ');
        activeProc.stdin.write(`${idStr}|${cleanCmd}|${cleanArg}\n`);
      } catch {
        clearTimeout(timer);
        this.pending.delete(idStr);
        resolve({ ok: false, value: 'write-failed' });
      }
    });
  }

  /** The title of the window in front, or `whenUnknown` if the helper did not answer. */
  async getActiveWindowTitle({ whenUnknown = '' } = {}) {
    const res = await this._send('TITLE');
    return res.ok ? res.value : whenUnknown;
  }

  async getForegroundPoe2Identity({ onTimeout = null } = {}) {
    const res = await this._send('POE_FOREGROUND_ID');
    if (!res.ok && res.value === 'timeout') return onTimeout;
    this.gameRunsAsAdmin = Boolean(res.ok && res.value === 'runs-as-admin');
    this.isNativeHelperMissing = !res.ok && res.value === 'verified-native-helper-required';
    return res.ok && /^\d+:\d+$/.test(res.value) ? res.value : null;
  }

  /** The verified game window itself, in physical screen pixels, or null. */
  async getPoe2WindowBounds() {
    if (!this.usingNativeHelper || this.stopping) return null;
    const res = await this._send('POE_WINDOW', '', 800);
    const match = res.ok && /^(-?\d{1,10}),(-?\d{1,10}),(\d{1,10}),(\d{1,10}),([01])$/.exec(res.value);
    if (!match) return null;
    const [x, y, width, height] = match.slice(1, 5).map(Number);
    const min = -2147483648;
    const max = 2147483647;
    if (x < min || x > max || y < min || y > max || width <= 0 || height <= 0 ||
        width > max || height > max || x + width > max || y + height > max) return null;
    return { x, y, width, height, focused: match[5] === '1' };
  }

  /** The answer of the two window order commands, or null without one to trust: an older helper, a timeout, the fallback. */
  async _askWindowOrder(command, arg) {
    if (!this.usingNativeHelper || this._shuttingDown) return null;
    const res = await this._send(command, arg, 800);
    if (!res.ok) return null;
    try {
      const answer = JSON.parse(res.value);
      return answer?.ok === true ? answer : null;
    } catch {
      return null;
    }
  }

  clearPointPoe2Target() {
    this._lastPointPoe2Hwnd = 0;
    this._lastPointPoe2Pid = 0;
    this._lastPointPoe2At = 0;
    this._lastPointPoe2Session = null;
  }

  /** Is the verified game the very first window under this point (in real screen pixels), apart from our own? */
  async isPoe2DirectlyUnderPoint(point, overlayPid) {
    this.clearPointPoe2Target();
    const x = Math.round(point?.x);
    const y = Math.round(point?.y);
    if (![x, y].every((n) => Number.isInteger(n) && Math.abs(n) <= 2147483647) || !Number.isInteger(overlayPid) || overlayPid <= 0) return false;
    const answer = await this._askWindowOrder('POE_UNDER_POINT', x + ' ' + y + ' ' + overlayPid);
    if (answer?.underPoint === 'poe2' || answer?.underPoint === 'poe2-elevated') {
      if (Number.isSafeInteger(answer.hwnd) && answer.hwnd > 0) {
        this._lastPointPoe2Hwnd = answer.hwnd;
        this._lastPointPoe2Pid = Number.isSafeInteger(answer.pid) && answer.pid > 0 ? answer.pid : 0;
        this._lastPointPoe2At = Date.now();
        this._lastPointPoe2Session = this.focusSession || 0;
      }
      return answer.underPoint === 'poe2' ? true : 'elevated';
    }
    return false;
  }

  /** Puts our own window right behind the app in front (or under a clicked backdrop point), still visible and clickable. False when the helper cannot place it behind another app. */
  async lowerOverlayBehindForeground(win, point = null) {
    let handle = null;
    try { handle = win.getNativeWindowHandle(); } catch { /* the window is gone */ }
    if (!Buffer.isBuffer(handle) || (handle.length !== 8 && handle.length !== 4)) return false;
    const hwnd = handle.length === 8 ? handle.readBigUInt64LE(0) : handle.readUInt32LE(0);
    let arg = hwnd + ' ' + process.pid;
    if (point && typeof point === 'object') {
      const x = Math.round(point.x);
      const y = Math.round(point.y);
      if ([x, y].every((n) => Number.isInteger(n) && Math.abs(n) <= 2147483647)) {
        arg += ' ' + x + ' ' + y;
      }
    }
    const answer = await this._askWindowOrder('LOWER_OVERLAY_BEHIND_FG', arg);
    return answer?.lowered === true && answer?.behindFg === true;
  }

  /** The monitor the game is on, in real pixels (not scaled by the Windows display setting), or null. */
  async getPoe2MonitorArea() {
    const res = await this._send('POE_MONITOR', '', 800);
    const [x, y, width, height] = res.ok ? String(res.value).split(',').map(Number) : [];
    return [x, y, width, height].every(Number.isFinite) && width > 0 && height > 0 ? { x, y, width, height } : null;
  }

  onForegroundScopedKey(cb) {
    if (typeof cb !== 'function') return () => {};
    this._poe2KeyListeners.add(cb);
    return () => this._poe2KeyListeners.delete(cb);
  }

  async setForegroundScopedKey(key = '') {
    if (this._shuttingDown) return { ok: false, value: 'shutting-down' };
    const clean = String(key || '').trim().toUpperCase();
    this._activeForegroundKey = clean;
    if (process.platform !== 'win32') {
      return { ok: !clean, value: clean ? 'non-windows' : 'off' };
    }
    if (!this.proc || this._shouldUpgradeToNative()) {
      if (this.proc && !this.usingNativeHelper) {
        const oldProc = this.proc;
        this.proc = null;
        try { oldProc.kill(); } catch { /* ignore */ }
      }
      this.start();
    }
    if (!this.usingNativeHelper) {
      return { ok: !clean, value: clean ? 'native-helper-unavailable' : 'off' };
    }
    const res = await this._send('WATCH_POE2_KEY', clean || 'OFF', 1500);
    return {
      ok: Boolean(res?.ok && (clean ? res.value === 'watching' : res.value === 'off')),
      value: res?.value || 'failed',
    };
  }

  async isPoe2Focused() {
    return Boolean(await this.getForegroundPoe2Identity());
  }

  async captureForegroundPoe2Frame(expectedIdentity = null) {
    const identity = expectedIdentity || await this.getForegroundPoe2Identity();
    if (!identity || !/^\d+:\d+$/.test(identity)) return { ok: false, code: 'NOT_POE2_FOREGROUND' };
    const helper = (this.nativeFailed && Date.now() < (this.nativeRetryAfter || 0)) ? null : this._resolveNativeHelperPath();
    if (!helper || this._shuttingDown) return { ok: false, code: 'CAPTURE_UNAVAILABLE' };
    // One native, HWND-bound frame. PrintWindow may stall, so time out only
    // this child without blocking the persistent input/OCR helper.
    return new Promise((resolve) => {
      const child = execFile(helper, ['--capture-poe2-frame-once', identity], {
        windowsHide: true,
        shell: false,
        timeout: 2500,
        maxBuffer: 12 * 1024 * 1024,
        encoding: 'utf8',
      }, (error, stdout) => {
        const result = String(stdout || '').replace(/^\uFEFF/, '').trim();
        if (!error && result === 'NOT_POE2_FOREGROUND') {
          return resolve({ ok: false, code: 'NOT_POE2_FOREGROUND' });
        }
        const buffer = !error && /^[A-Za-z0-9+/]+={0,2}$/.test(result) && result.length % 4 === 0
          ? Buffer.from(result, 'base64') : null;
        const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
        if (!buffer || buffer.length < 24 || buffer.length > MAX_FRAME_BYTES ||
            !buffer.subarray(0, 8).equals(pngSignature)) {
          return resolve({ ok: false, code: 'CAPTURE_UNAVAILABLE' });
        }
        return resolve({ ok: true, dataUrl: 'data:image/png;base64,' + result });
      });
      child.stdin?.on('error', () => {});
      child.stdin?.end();
    });
  }

  async isPoe2Running() {
    const res = await this._send('POE_RUNNING', '', 1000);
    return Boolean(res.ok && res.value.trim() === '1');
  }

  async listBrowserWindowHandles() {
    const res = await this._send('LIST_BROWSER_HWNDS', '', 1000);
    if (!res.ok || !res.value) return [];
    return res.value
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^\d+$/.test(s));
  }

  async listBrowserWindowsDetailed() {
    const res = await this._send('LIST_BROWSER_WINDOWS_DETAILED', '', 1000);
    if (!res.ok || !res.value) return [];
    const out = [];
    for (const rawEntry of String(res.value).split(',')) {
      const entry = rawEntry.trim();
      if (!entry) continue;
      const firstSep = entry.indexOf(':');
      const secondSep = firstSep > 0 ? entry.indexOf(':', firstSep + 1) : -1;
      if (firstSep <= 0 || secondSep <= firstSep + 1) continue;
      const hwnd = entry.slice(0, firstSep).trim();
      const pid = Number(entry.slice(firstSep + 1, secondSep).trim());
      const titleB64 = entry.slice(secondSep + 1).trim();
      if (!/^\d+$/.test(hwnd) || !Number.isInteger(pid) || pid <= 0) continue;
      let title = '';
      if (titleB64) {
        try {
          title = Buffer.from(titleB64, 'base64').toString('utf8');
        } catch {
          title = '';
        }
      }
      out.push({ hwnd, pid, title });
    }
    return out;
  }

  async closeBrowserWindowHandle(hWnd) {
    if (!hWnd) return false;
    const res = await this._send('CLOSE_BROWSER_HWND', String(hWnd), 1000);
    return Boolean(res.ok && (res.value === 'closed' || res.value === 'already-closed'));
  }

  async closePobByPid(pid) {
    const n = Number(pid || 0);
    if (!Number.isInteger(n) || n <= 0) return { ok: false, status: 'invalid' };
    const res = await this._send('CLOSE_POB_PID', String(n), 3500);
    return { ok: Boolean(res.ok && res.value === 'closed'), status: res.value || 'error' };
  }

  async getPoe2ExecutablePath() {
    const res = await this._send('POE_PATH');
    return res.ok ? res.value.trim() : '';
  }

  setInteractiveSession(generation, opening = true) {
    this.clearPointPoe2Target();
    if (opening) this.lastOpenedSession = generation;
    this.focusSession = generation;
    if (this.usingNativeHelper && !this.legacyFocus) {
      const proc = this.proc;
      void this._send('INTERACTIVE_SESSION', String(generation), 800).then(reply => {
        if (proc !== this.proc) return;
        if (reply.value === 'unknown') this.legacyFocus = true;
        this.popupFocusVerified = reply.value === 'updated-popup';
      });
    }
  }

  async getForegroundOwner() {
    const res = await this._send('FOREGROUND_OWNER', '', 500);
    if (!res.ok && res.value === 'unknown') this.legacyFocus = true;
    if (this.legacyFocus || res.value === 'unknown') {
      const title = await this.getActiveWindowTitle();
      if (/^path of exile 2$/i.test(title.trim())) return 'game';
      if (/^poe2 companion(?: overlay)?$/i.test(title.trim())) return String(process.pid);
    }
    return res.ok ? res.value : 'unknown';
  }

  async focusPoe2(generation = this.focusSession || 0, owner = process.pid, popup = null) {
    this._lastFocusResult = '';
    if (generation !== (this.focusSession || 0)) {
      this._lastFocusResult = 'stale';
      return false;
    }
    const targetHwnd = !popup && this._lastPointPoe2Hwnd > 0 &&
      this._lastPointPoe2Session === generation && Date.now() - (this._lastPointPoe2At || 0) < 15000
      ? this._lastPointPoe2Hwnd
      : 0;
    const ticket = this.usingNativeHelper && !this.legacyFocus
      ? [focusDeadline(), generation, owner, ...(popup ? [popup] : targetHwnd ? [0, targetHwnd] : [])].join('|')
      : focusDeadline();
    let res = await this._send('FOCUS_POE', ticket, 800);
    // Older session-aware helpers reject the fourth field as stale. Only
    // retry when the PID uniquely identifies this same foreground Trade page.
    if (popup && !this.popupFocusVerified && res.value === 'stale' && Date.now() < Number(ticket.split('|')[0])) {
      const windows = (await this.listBrowserWindowsDetailed()).filter(row => row.pid === owner);
      if (windows.length !== 1 || windows[0].hwnd !== String(popup)
          || windows[0].title !== await this.getActiveWindowTitle()
          || !TRADE_TITLE_RE.test(windows[0].title) || await this.getForegroundOwner() !== String(owner)
          || generation !== this.focusSession) {
        this._lastFocusResult = 'stale';
        return false;
      }
      res = await this._send('FOCUS_POE', ticket.split('|').slice(0, 3).join('|'), 800);
    }
    this._lastFocusResult = res.ok ? String(res.value || '') : '';
    return Boolean(res.ok && res.value === 'focused');
  }

  async getPobWindowBounds() {
    const res = await this._send('POB_WINDOW', '', 800);
    if (!res.ok || !res.value || res.value === 'not-found' || res.value === 'minimized') {
      return { found: false, minimized: res.value === 'minimized' };
    }
    const parts = res.value.split(',').map((n) => Number(n));
    if (parts.length < 5 || parts.slice(0, 4).some((n) => !Number.isFinite(n))) {
      return { found: false, minimized: false };
    }
    return {
      found: true,
      minimized: false,
      x: parts[0],
      y: parts[1],
      width: parts[2],
      height: parts[3],
      focused: parts[4] === 1,
    };
  }

  async focusPob() {
    const res = await this._send('FOCUS_POB', focusDeadline(), 800);
    return Boolean(res.ok && res.value === 'focused');
  }

  /**
   * Reads the text in a picture. `unavailable` means that Windows has no text recognition for the player's languages,
   * so another try with a better picture cannot help.
   */
  async readImageText(filePath, timeoutMs = 1050) {
    const none = { text: null, unavailable: false };
    if (!filePath) return none;
    const res = await this._send('OCR_FILE', filePath, timeoutMs);
    const val = res.ok ? String(res.value || '').trim() : '';
    if (val === 'OCR_UNAVAILABLE') return { text: null, unavailable: true };
    if (!val || val === 'OCR_TIMEOUT' || val === 'OCR_ERROR' || val === 'OCR_EMPTY') return none;
    return { text: val.startsWith('B64:') ? Buffer.from(val.slice(4), 'base64').toString('utf8') : val, unavailable: false };
  }

  async ocrImageFile(filePath, timeoutMs = 1050) {
    return (await this.readImageText(filePath, timeoutMs)).text;
  }

  _recycleWedgedHelper(targetProc) {
    if (!targetProc || this.proc !== targetProc || this._shuttingDown) return false;
    if (this.isBorrowingClipboard || this._clipboardAtRisk || this._clipboardUnrestored) return false;
    this.proc = null;
    this.usingNativeHelper = false;
    this.buffer = '';
    for (const [idStr, entry] of [...this.pending.entries()]) {
      if (entry.proc === targetProc) {
        this.pending.delete(idStr);
        clearTimeout(entry.timer);
        entry.resolve({ ok: false, value: 'helper-recycled' });
      }
    }
    try { targetProc.kill(); } catch { /* ignore */ }
    return true;
  }

  /**
   * Single-call in-memory native capture + targeted crop + Windows OCR for Auto-Pause.
   * Eliminates PNG/base64/downscale/temp-file round-trips. Falls back cleanly with
   * `{ ok: false, code: 'UNSUPPORTED' }` when running against an older helper binary.
   */
  async captureAndOcrPauseScreen(expectedIdentity = null, timeoutMs = 1200) {
    if (!this.usingNativeHelper || this.stopping) return { ok: false, code: 'NATIVE_SNAPSHOT_UNAVAILABLE' };
    if (this._supportsPauseOcr === false) return { ok: false, code: 'UNSUPPORTED' };
    const arg = isForegroundIdentity(expectedIdentity) ? String(expectedIdentity).trim() : '';
    const sendPromise = this._send('CAPTURE_PAUSE_OCR', arg, timeoutMs);
    const sentProc = this.proc;
    const res = await sendPromise;
    if (!res.ok) {
      if (String(res.value || '').trim() === 'unknown') {
        this._supportsPauseOcr = false;
        return { ok: false, code: 'UNSUPPORTED' };
      }
      if (String(res.value || '').trim() === 'timeout') {
        // A single slow cold OCR (e.g. ~1.3s) should not kill a live helper. Probe liveness first,
        // and only recycle if the helper is genuinely wedged AND no clipboard restore/backup is pending.
        if (sentProc && this.proc === sentProc && !this.isBorrowingClipboard && !this._clipboardAtRisk && !this._clipboardUnrestored && !this._shuttingDown) {
          const probe = await this._send('TITLE', '', 300);
          if (!probe.ok && String(probe.value || '').trim() === 'timeout') {
            this._recycleWedgedHelper(sentProc);
          }
        }
        return { ok: false, code: 'CAPTURE_TIMEOUT' };
      }
      return { ok: false, code: 'NATIVE_OCR_UNAVAILABLE' };
    }
    const raw = String(res.value || '').trim();
    if (raw === 'NOT_POE2_FOREGROUND') return { ok: false, code: 'NOT_POE2_FOREGROUND' };
    if (raw === 'OCR_UNAVAILABLE' || raw === 'OCR_TIMEOUT' || raw === 'OCR_ERROR' || raw === 'CAPTURE_UNAVAILABLE') {
      return { ok: false, code: raw };
    }
    const parts = raw.split('|');
    if (parts[0] === 'CAPTURE_OCR_EMPTY' && parts.length === 3) {
      const id = parts[1];
      const dim = /^(\d{2,4})x(\d{2,4})$/.exec(parts[2]);
      if (!isForegroundIdentity(id) || !dim) return { ok: false, code: 'INVALID_RESPONSE' };
      return { ok: true, foregroundIdentity: id, imageSize: { width: Number(dim[1]), height: Number(dim[2]) }, ocr: null, inMemory: true };
    }
    if (parts[0] === 'CAPTURE_OCR_OK' && parts.length === 4) {
      const id = parts[1];
      const dim = /^(\d{2,4})x(\d{2,4})$/.exec(parts[2]);
      if (!isForegroundIdentity(id) || !dim || !parts[3]) return { ok: false, code: 'INVALID_RESPONSE' };
      const parsed = parseOcrLineDetails(parts[3]);
      if (!parsed) return { ok: false, code: 'INVALID_RESPONSE' };
      return { ok: true, foregroundIdentity: id, imageSize: { width: Number(dim[1]), height: Number(dim[2]) }, ocr: parsed, inMemory: true };
    }
    return { ok: false, code: 'INVALID_RESPONSE' };
  }

  /**
   * Read-only diagnostic helper query: current foreground HWND/PID and whether the
   * overlay window carries WS_EX_NOACTIVATE. Returns null if unsupported by older helper.
   */
  async getFocusHandoffState(overlayHwndDecimal = '', timeoutMs = 250) {
    if (!this.usingNativeHelper || this.stopping) return null;
    if (this._supportsFocusState === false) return null;
    const clean = /^\d{1,20}$/.test(String(overlayHwndDecimal || '')) ? String(overlayHwndDecimal) : '';
    const res = await this._send('FOCUS_HANDOFF_STATE', clean, timeoutMs);
    if (!res.ok) {
      if (String(res.value || '').trim() === 'unknown') this._supportsFocusState = false;
      return null;
    }
    const match = /^([0-9a-fA-F]{1,16}):(\d+)\|([01\-])$/.exec(String(res.value || '').trim());
    if (!match) return null;
    return {
      foregroundHwnd: '0x' + match[1].toLowerCase(),
      foregroundPid: Number(match[2]),
      wsExNoActivate: match[3] === '-' ? null : match[3] === '1',
    };
  }

  /**
   * Whose content is on the clipboard now. `ownWrite`: the app itself put it there (a chat command, or the player's
   * earlier content coming back). `recoveryPending`: the player's content may still have to be put back.
   */
  async getClipboardState() {
    const res = await this._send('CLIP_STATE', '', 500);
    const [, sequence, own, pending] = (res.ok && /^(\d+),([01]),([01])$/.exec(String(res.value).trim())) || [];
    if (sequence) {
      if (!this.isBorrowingClipboard) this._clipboardAtRisk = pending === '1';
      return { sequence: Number(sequence) || null, ownWrite: own === '1', recoveryPending: pending === '1' };
    }
    return {
      // Nothing else is worth asking a helper that did not answer in time. The fallback does not know the question.
      sequence: res.value === 'timeout' ? null : await this.getClipboardSequenceNumber(),
      ownWrite: false,
      recoveryPending: this.isBorrowingClipboard || this._clipboardAtRisk,
    };
  }

  async getClipboardSequenceNumber() {
    const res = await this._send('CLIP_SEQ', '', 500);
    if (!res.ok) return null;
    const n = Number(String(res.value || '').trim());
    // Windows answers 0 when it does not let us look at the clipboard.
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  async isSnipToolActive() {
    const res = await this._send('IS_SNIP_ACTIVE', '', 600);
    return Boolean(res.ok && String(res.value || '').trim() === '1');
  }

  async copyHoveredItem(mode = 'price', expectedIdentity = null, triggerKey = '') {
    const identity = expectedIdentity || await this.getForegroundPoe2Identity();
    if (!identity || !/^\d+:\d+$/.test(identity)) return { ok: false, status: 'not-focused', text: '' };
    const cleanTrigger = String(triggerKey || '').replace(/[^A-Za-z0-9+_-]/g, '').slice(0, 24);
    const isCraft = String(mode || '').toLowerCase() === 'craft';
    const arg = isCraft ? `${identity};${cleanTrigger};craft` : (cleanTrigger ? `${identity};${cleanTrigger}` : identity);
    // Wait comfortably past native helper's 1200ms monotonic queue+input expiry so timed-out requests never fire late!
    const res = await this._send('COPY_ITEM', arg, 2200);
    if (!res.ok) return { ok: false, status: 'helper-error', text: '' };
    const val = String(res.value || '');
    if (val.startsWith('ITEM:') || val.startsWith('ITEM_RESTORE_FAILED:')) {
      const restoreFailed = val.startsWith('ITEM_RESTORE_FAILED:');
      const b64 = val.slice(restoreFailed ? 'ITEM_RESTORE_FAILED:'.length : 'ITEM:'.length);
      try {
        const text = Buffer.from(b64, 'base64').toString('utf8');
        return {
          ok: Boolean(text),
          status: text ? (restoreFailed ? 'copied-clipboard-restore-failed' : 'copied') : 'empty',
          text,
          ...(restoreFailed ? { clipboardRestoreFailed: true } : {}),
        };
      } catch {
        return { ok: false, status: 'decode-error', text: '' };
      }
    }
    const rawStatus = val.toLowerCase();
    const status = rawStatus === 'clipboard_preserve_unsafe'
      ? 'clipboard-preserve-unsafe'
      : rawStatus === 'clipboard_changed'
        ? 'clipboard-changed'
        : rawStatus === 'clipboard_busy'
          ? 'clipboard-busy'
          : rawStatus === 'clipboard_restore_failed'
            ? 'clipboard-restore-failed'
            : rawStatus === 'clipboard_recovery_pending'
              ? 'clipboard-recovery-pending'
              : (rawStatus || 'empty');
    return {
      ok: false,
      status,
      text: '',
      ...(status === 'clipboard-restore-failed' ? { clipboardRestoreFailed: true } : {}),
    };
  }

  async sendCopy() {
    const identity = await this.getForegroundPoe2Identity();
    if (!identity) return { ok: false, value: 'not-focused' };
    return this._send('COPY', identity);
  }

  async menuVersion(inventoryKey = 73) {
    const result = await this._send('MENU_VERSION', String(inventoryKey));
    return result.ok && /^\d+$/.test(result.value) ? result.value : '';
  }

  async shortcutHeld(key) {
    const button = key.split('+').pop();
    const result = await this._send('SHORTCUT_HELD', /^\d$/.test(button) ? 'D' + button : button);
    return result.ok && result.value === '1';
  }

  async sendPauseKey(pauseKey = 'esc', expectedIdentity = null, menuVersion = '') {
    const identity = expectedIdentity || await this.getForegroundPoe2Identity();
    if (!identity || !/^\d+:\d+$/.test(identity)) return { ok: false, value: 'not-focused' };
    const normalized = String(pauseKey || 'esc').toLowerCase() === 'p' ? 'p' : 'esc';
    return this._send('PAUSE', identity + '|' + normalized + (menuVersion ? '|' + menuVersion : ''), 1500);
  }

  async sendChatCommand(command) {
    // Safety: single-flight guard prevents hotkey auto-repeat bursts from queuing multiple chat commands!
    if (this._chatInFlight) return { ok: false, value: 'busy' };
    this._chatInFlight = true;
    try {
      // Safety: only fire chat commands when Path of Exile 2 is focused
      const identity = await this.getForegroundPoe2Identity();
      if (!identity) return { ok: false, value: this.gameRunsAsAdmin || this.isNativeHelperMissing ? 'focus-unverified' : 'not-focused' };
      this.isBorrowingClipboard = true;
      this.clipboardLoans += 1;
      this.lentText = String(command).trim();
      // Wait past native 1200ms expiry + 450ms post-paste settle + clipboard restore retries so response is always authoritative!
      const res = await this._send('CHAT', identity + '|' + command, 2600);
      const value = res?.value || 'failed';
      const sentOk = Boolean(res?.ok && (res?.value === 'sent' || res?.value === 'sent-clipboard-restore-failed'));
      this._clipboardAtRisk = ['sent-clipboard-restore-failed', 'clipboard-restore-failed', 'clipboard-recovery-pending', 'timeout'].includes(value);
      return {
        ok: sentOk,
        value,
        clipboardRestoreFailed: ['sent-clipboard-restore-failed', 'clipboard-restore-failed', 'bridge exited'].includes(value),
      };
    } finally {
      this._chatInFlight = false;
      this.isBorrowingClipboard = false;
    }
  }

  /**
   * First step of quitting, before anything is awaited: no more key presses, window changes or F2
   * events. The helper itself keeps running so it can finish putting the clipboard back.
   */
  beginShutdown() {
    if (this._shuttingDown) return;
    if (this.proc && this.usingNativeHelper && this._activeForegroundKey) this._send('WATCH_POE2_KEY', 'OFF', 500);
    this._shuttingDown = true;
  }

  // Quitting was called off, or the app starts its services again after a failed start.
  cancelShutdown() {
    this._shuttingDown = false;
  }

  /**
   * Closes the helper's input and waits for it to exit on its own. Any exit other than a clean 0 means
   * the player's clipboard may not have been put back.
   */
  async stopGracefully(timeoutMs = CLIPBOARD_RECOVERY_WAIT_MS) {
    this.beginShutdown();
    const p = this.proc;
    if (!p) return { ok: !this._clipboardLost, forcedKill: false, clipboardRecoveryFailed: this._clipboardLost };
    // The PowerShell fallback never touches the clipboard, so there is nothing to wait for with it.
    const holdsClipboard = this.usingNativeHelper;
    const waitMs = Math.max(300, Number(timeoutMs) || CLIPBOARD_RECOVERY_WAIT_MS);
    const { code = null, forcedKill = false } = await new Promise((resolve) => {
      const forceKill = () => {
        try { p.kill(); } catch { /* ignore */ }
        resolve({ forcedKill: true });
      };
      const timer = setTimeout(forceKill, holdsClipboard ? waitMs : Math.min(waitMs, 1500));
      p.once('exit', (exitCode) => {
        clearTimeout(timer);
        resolve({ code: exitCode });
      });
      try {
        p.stdin.end();
      } catch {
        clearTimeout(timer);
        forceKill();
      }
    });
    if (this.proc === p) this.proc = null;
    this.usingNativeHelper = false;
    const ok = code === 0 && !this._clipboardLost;
    return { ok, forcedKill, clipboardRecoveryFailed: this._clipboardLost || (holdsClipboard && !ok) };
  }

  stop() {
    this._shuttingDown = true;
    if (this.proc) {
      try {
        this.proc.kill();
      } catch {
        // ignore
      }
      this.proc = null;
      this.usingNativeHelper = false;
    }
  }
}

module.exports = { WindowsInputBridge, CLIPBOARD_RECOVERY_WAIT_MS };

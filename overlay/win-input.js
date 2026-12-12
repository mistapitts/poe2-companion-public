const { spawn } = require('child_process');

/**
 * Lightweight persistent PowerShell worker for Windows-native window inspection
 * and GGG-legal single-action macros (Ctrl+C copy, /hideout, /remaining).
 * Avoids spawning a fresh PowerShell process on every hotkey press.
 */
class WindowsInputBridge {
  constructor() {
    this.proc = null;
    this.pending = [];
    this.buffer = '';
    this.ready = false;
  }

  start() {
    if (process.platform !== 'win32' || this.proc) return;

    const psScript = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class WinUser32 {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
}
"@
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $parts = $line.Split('|', 2)
  $cmd = $parts[0]
  $arg = if ($parts.Length -gt 1) { $parts[1] } else { '' }
  try {
    if ($cmd -eq 'TITLE') {
      $h = [WinUser32]::GetForegroundWindow()
      $sb = New-Object System.Text.StringBuilder 256
      [void][WinUser32]::GetWindowText($h, $sb, 256)
      [Console]::Out.WriteLine("OK|" + $sb.ToString())
    } elseif ($cmd -eq 'POE_PATH') {
      $p = Get-Process | Where-Object { $_.ProcessName -match '^PathOfExile' -and $_.Path } | Select-Object -First 1 -ExpandProperty Path
      [Console]::Out.WriteLine("OK|" + $(if ($p) { $p } else { '' }))
    } elseif ($cmd -eq 'COPY') {
      Start-Sleep -Milliseconds 40
      [System.Windows.Forms.SendKeys]::SendWait('^c')
      Start-Sleep -Milliseconds 60
      [Console]::Out.WriteLine('OK|copied')
    } elseif ($cmd -eq 'PAUSE') {
      $waited = 0
      while ($waited -lt 360 -and ([System.Windows.Forms.Control]::ModifierKeys -ne [System.Windows.Forms.Keys]::None)) {
        Start-Sleep -Milliseconds 15
        $waited += 15
      }
      $h = [WinUser32]::GetForegroundWindow()
      $sb = New-Object System.Text.StringBuilder 256
      [void][WinUser32]::GetWindowText($h, $sb, 256)
      if ($sb.ToString() -notmatch 'Path of Exile 2') {
        [Console]::Out.WriteLine('OK|not-focused')
      } elseif ([System.Windows.Forms.Control]::ModifierKeys -ne [System.Windows.Forms.Keys]::None) {
        [Console]::Out.WriteLine('OK|modifiers-held')
      } else {
        $keySeq = if ($arg -eq 'p') { 'p' } else { '{ESC}' }
        [System.Windows.Forms.SendKeys]::SendWait($keySeq)
        Start-Sleep -Milliseconds 35
        [Console]::Out.WriteLine('OK|paused')
      }
    } elseif ($cmd -eq 'CHAT') {
      $escaped = $arg -replace '([+^%~(){}\\[\\]])', '{$1}'
      [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
      Start-Sleep -Milliseconds 35
      [System.Windows.Forms.SendKeys]::SendWait($escaped)
      Start-Sleep -Milliseconds 25
      [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
      [Console]::Out.WriteLine('OK|sent')
    } else {
      [Console]::Out.WriteLine('ERR|unknown')
    }
  } catch {
    [Console]::Out.WriteLine('ERR|' + $_.Exception.Message)
  }
  [Console]::Out.Flush()
}
`;

    this.proc = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }
    );

    this.proc.stdout.on('data', (chunk) => {
      this.buffer += chunk.toString('utf8');
      let idx;
      while ((idx = this.buffer.indexOf('\n')) !== -1) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        const next = this.pending.shift();
        if (next) {
          const [status, ...rest] = line.split('|');
          next.resolve({ ok: status === 'OK', value: rest.join('|') });
        }
      }
    });

    this.proc.on('exit', () => {
      this.proc = null;
      while (this.pending.length) {
        this.pending.shift().resolve({ ok: false, value: 'bridge exited' });
      }
    });

    this.ready = true;
  }

  _send(cmd, arg = '') {
    if (process.platform !== 'win32') {
      return Promise.resolve({ ok: false, value: 'non-windows' });
    }
    if (!this.proc) this.start();
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ ok: false, value: 'timeout' }), 1500);
      this.pending.push({
        resolve: (res) => {
          clearTimeout(timer);
          resolve(res);
        },
      });
      this.proc.stdin.write(`${cmd}|${arg}\n`);
    });
  }

  async getActiveWindowTitle() {
    const res = await this._send('TITLE');
    return res.ok ? res.value : '';
  }

  async isPoe2Focused() {
    const title = await this.getActiveWindowTitle();
    return /path of exile 2/i.test(title);
  }

  async getPoe2ExecutablePath() {
    const res = await this._send('POE_PATH');
    return res.ok ? res.value.trim() : '';
  }

  async sendCopy() {
    return this._send('COPY');
  }

  async sendPauseKey(pauseKey = 'esc') {
    const focused = await this.isPoe2Focused();
    if (!focused) return { ok: false, value: 'Path of Exile 2 is not focused' };
    const normalized = String(pauseKey || 'esc').toLowerCase() === 'p' ? 'p' : 'esc';
    return this._send('PAUSE', normalized);
  }

  async sendChatCommand(command) {
    // Safety: only fire chat commands when Path of Exile 2 is focused
    const focused = await this.isPoe2Focused();
    if (!focused) return { ok: false, value: 'Path of Exile 2 is not focused' };
    return this._send('CHAT', command);
  }

  stop() {
    if (this.proc) {
      try {
        this.proc.kill();
      } catch {
        // ignore
      }
      this.proc = null;
    }
  }
}

module.exports = { WindowsInputBridge };

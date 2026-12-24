const { TRADE_TITLE_RE } = require('./trade-title');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

function getWindowsBrowserCandidates() {
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const localAppData = process.env.LOCALAPPDATA || '';
  return [
    {
      id: 'chrome',
      name: 'Chrome',
      supportsAppPopup: true,
      paths: [
        path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        localAppData ? path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
      ],
    },
    {
      id: 'edge',
      name: 'Edge',
      supportsAppPopup: true,
      paths: [
        path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      ],
    },
    {
      id: 'brave',
      name: 'Brave',
      supportsAppPopup: true,
      paths: [
        path.join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
        localAppData ? path.join(localAppData, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe') : '',
      ],
    },
    {
      id: 'firefox',
      name: 'Firefox',
      supportsAppPopup: false,
      paths: [
        path.join(pf, 'Mozilla Firefox', 'firefox.exe'),
        path.join(pf86, 'Mozilla Firefox', 'firefox.exe'),
      ],
    },
  ];
}

function detectInstalledBrowsers() {
  if (process.platform !== 'win32') {
    return { browsers: [], defaultPopupBrowser: null };
  }
  const browsers = [];
  for (const entry of getWindowsBrowserCandidates()) {
    const found = entry.paths.find((p) => p && fs.existsSync(p));
    if (found) {
      browsers.push({
        id: entry.id,
        name: entry.name,
        exePath: found,
        supportsAppPopup: entry.supportsAppPopup,
      });
    }
  }
  const defaultPopupBrowser = browsers.find((b) => b.supportsAppPopup) || browsers[0] || null;
  return { browsers, defaultPopupBrowser };
}

function resolveTradeBrowserInfo(preference = 'system', detected = null) {
  const det = detected || detectInstalledBrowsers();
  const pref = String(preference || 'system').toLowerCase();

  if (pref === 'in-overlay') {
    return { mode: 'in-overlay', id: 'in-overlay', label: 'Inside PoE2 Companion', browser: null };
  }
  if (pref === 'system') {
    return { mode: 'system', id: 'system', label: 'Default Browser', browser: null };
  }
  if (pref === 'auto-popup') {
    if (det.defaultPopupBrowser) {
      return {
        mode: det.defaultPopupBrowser.supportsAppPopup ? 'app-popup' : 'external-window',
        id: det.defaultPopupBrowser.id,
        label: `${det.defaultPopupBrowser.name} Popup`,
        browser: det.defaultPopupBrowser,
      };
    }
    return { mode: 'system', id: 'system', label: 'Default Browser', browser: null };
  }

  const chosen = det.browsers.find((b) => b.id === pref);
  if (chosen) {
    return {
      mode: chosen.supportsAppPopup ? 'app-popup' : 'external-window',
      id: chosen.id,
      label: chosen.supportsAppPopup ? `${chosen.name} Popup` : chosen.name,
      browser: chosen,
    };
  }
  return { mode: 'system', id: 'system', label: 'Default Browser', browser: null };
}

// The window of the overlay itself. A folder or a web page can have "PoE2 Companion" in its title as well.
const OVERLAY_TITLE_RE = /^poe2 companion(?: overlay)?$/i;
const AUTO_CLOSE_MS = 5 * 60 * 1000;
const ALLOWED_TRADE_URL_RE = /^https:\/\/(?:www\.)?(?:pathofexile\.com\/trade2\/|pathofexile2\.com\/trade)/i;
const ALLOWED_IN_OVERLAY_HOSTS = new Set([
  'pathofexile.com',
  'www.pathofexile.com',
  'pathofexile2.com',
  'www.pathofexile2.com',
  'steamcommunity.com',
  'store.steampowered.com',
  'login.steampowered.com',
  'www.epicgames.com',
  'epicgames.com',
  'login.live.com',
  'login.microsoftonline.com',
  'accounts.sony.com',
  'id.sonyentertainmentnetwork.com',
]);

function isAllowedInOverlayNav(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return ALLOWED_IN_OVERLAY_HOSTS.has(host) || host.endsWith('.pathofexile.com') || host.endsWith('.pathofexile2.com');
  } catch {
    return false;
  }
}

class TradeBrowserManager {
  constructor({ winInput, BrowserWindow, shell, spawnBrowser = spawn }) {
    this.spawnBrowser = spawnBrowser;
    this.winInput = winInput;
    this.BrowserWindow = BrowserWindow;
    this.shell = shell;
    this.activePopup = null; // { mode: 'in-overlay'|'external', win?, hwnd?, openedAt }
    this._openSequence = 0;
    this._pagesStarted = 0; // how often the window inside the app began to open a page
    this.detected = detectInstalledBrowsers();
  }

  getDetectedBrowsers() {
    this.detected = detectInstalledBrowsers();
    return this.detected;
  }

  getResolvedLabel(preference = 'system') {
    return resolveTradeBrowserInfo(preference, this.detected).label;
  }

  isTradeWindowFocused() {
    return Boolean(
      this.activePopup &&
      this.activePopup.mode === 'in-overlay' &&
      this.activePopup.win &&
      !this.activePopup.win.isDestroyed() &&
      this.activePopup.win.isFocused()
    );
  }

  async _loadTradePage(win, url, label) {
    const myLoad = (this._lastLoad = (this._lastLoad || 0) + 1);
    const startedBefore = this._pagesStarted;
    try {
      await win.loadURL(url);
    } catch (err) {
      if (myLoad !== this._lastLoad) return { superseded: true };
      // An in-page navigation such as sign-in can abort the original load.
      const isReplaced = win.isDestroyed() ||
        (err?.code === 'ERR_ABORTED' && this._pagesStarted > startedBefore + 1);
      if (!isReplaced) {
        win.close();
        return { ok: false, error: `The Trade page could not be loaded (${err?.code || err?.message || 'unknown error'}). Check your internet connection and try again.` };
      }
    }
    if (win.isDestroyed() || this.activePopup?.win !== win) return { ok: false, superseded: true };
    return myLoad === this._lastLoad ? { ok: true, mode: 'in-overlay', label } : { superseded: true };
  }

  async openTradeUrl(url, { preference = 'system', bounds = null, logBoundary = null } = {}) {
    if (typeof url !== 'string' || !ALLOWED_TRADE_URL_RE.test(url)) {
      return { ok: false, error: 'Blocked URL: trade links must point to official pathofexile.com/trade2.' };
    }

    const sequence = ++this._openSequence;
    const session = this.winInput?.focusSession || 0;
    const info = resolveTradeBrowserInfo(preference, this.getDetectedBrowsers());

    // If switching away from an existing in-overlay window, close it instead of reusing it!
    if (info.mode !== 'in-overlay' && this.activePopup && this.activePopup.mode === 'in-overlay' && this.activePopup.win && !this.activePopup.win.isDestroyed()) {
      try { this.activePopup.win.close(); } catch { /* ignore */ }
      this.activePopup = null;
    }

    // Reuse active in-overlay trade window when in-overlay mode is selected
    if (info.mode === 'in-overlay' && this.activePopup && this.activePopup.mode === 'in-overlay' && this.activePopup.win && !this.activePopup.win.isDestroyed()) {
      const { win } = this.activePopup;
      win.show();
      win.focus();
      this.activePopup.openedAt = Date.now();
      this.activePopup.session = session;
      this.activePopup.logBoundary = logBoundary;
      return this._loadTradePage(win, url, info.label);
    }

    if (info.mode === 'in-overlay' && this.BrowserWindow) {
      const width = 1040;
      const height = 760;
      const x = bounds ? Math.round(bounds.x + Math.max(40, (bounds.width - width) / 2)) : undefined;
      const y = bounds ? Math.round(bounds.y + Math.max(40, (bounds.height - height) / 2)) : undefined;
      const win = new this.BrowserWindow({
        width,
        height,
        x,
        y,
        title: 'PoE2 Trade — Sign in once if prompted (auto-closes on teleport)',
        alwaysOnTop: true,
        autoHideMenuBar: true,
        webPreferences: {
          partition: 'persist:poe2trade',
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });
      win.setAlwaysOnTop(true, 'screen-saver');
      try {
        win.webContents.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
      } catch { /* ignore */ }
      win.webContents.setWindowOpenHandler(({ url: nextUrl }) => {
        if (this.shell && /^https:\/\//i.test(nextUrl)) {
          this.shell.openExternal(nextUrl).catch(() => {});
        }
        return { action: 'deny' };
      });
      win.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
        if (isMainFrame && !isSameDocument) this._pagesStarted += 1;
      });
      win.webContents.on('will-navigate', (ev, nextUrl) => {
        if (!isAllowedInOverlayNav(nextUrl)) {
          ev.preventDefault();
        }
      });
      win.webContents.on('will-redirect', (ev, nextUrl) => {
        if (!isAllowedInOverlayNav(nextUrl)) {
          ev.preventDefault();
        }
      });
      win.on('closed', () => {
        if (this.activePopup && this.activePopup.win === win) {
          this.activePopup = null;
        }
      });
      this.activePopup = { mode: 'in-overlay', win, session, logBoundary, openedAt: Date.now() };
      return this._loadTradePage(win, url, info.label);
    }

    if ((info.mode === 'app-popup' || info.mode === 'external-window') && info.browser && info.browser.exePath) {
      let beforeHandles = null;
      if (this.winInput) {
        try {
          const list = await this.winInput.listBrowserWindowHandles();
          beforeHandles = new Set(list);
        } catch {
          beforeHandles = null;
        }
      }
      if (sequence !== this._openSequence) return { superseded: true };
      const args = info.mode === 'app-popup'
        ? [`--app=${url}`, '--window-size=1040,760', '--new-window']
        : ['-new-window', url];

      try {
        const child = this.spawnBrowser(info.browser.exePath, args, {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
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
        if (!spawnOk) throw new Error('Browser spawn failed');
        child.unref();
        if (sequence !== this._openSequence) return { superseded: true };

        const popupRecord = {
          mode: 'external',
          session, logBoundary,
          hwnd: null,
          pid: Number.isInteger(child.pid) && child.pid > 0 ? child.pid : null,
          ownershipVerified: false,
          browserId: info.browser.id,
          openedAt: Date.now(),
        };
        this.activePopup = popupRecord;

        // Track ONLY a newly created popup whose process/window ownership can be positively verified;
        // if Chromium/Firefox delegates to an existing browser process, disable external auto-close rather than risking closing an unrelated user window!
        if (this.winInput && beforeHandles && popupRecord.pid) {
          popupRecord.capture = this._captureNewBrowserHwnd(beforeHandles, popupRecord).catch(() => {});
        }
        return { ok: true, mode: info.mode, label: info.label };
      } catch {
        // Fall through to system default browser
      }
    }

    if (this.shell && sequence === this._openSequence) {
      await this.shell.openExternal(url);
      if (sequence !== this._openSequence) return { superseded: true };
      this.activePopup = null;
      return { ok: true, mode: 'system', label: info.label };
    }
    if (sequence !== this._openSequence) return { superseded: true };
    return { ok: false, error: 'Unable to open browser.' };
  }

  async _captureNewBrowserHwnd(beforeHandles, popupRecord) {
    if (!popupRecord || !popupRecord.pid) return;
    // Only establish external-window ownership when the winInput helper can prove exact PID + Trade-title match!
    if (typeof this.winInput?.listBrowserWindowsDetailed !== 'function') {
      popupRecord.ownershipVerified = false;
      popupRecord.hwnd = null;
      return;
    }
    for (let attempt = 0; attempt < 12; attempt++) {
      await new Promise((r) => setTimeout(r, 250));
      if (this.activePopup !== popupRecord) return;
      const detailed = await this.winInput.listBrowserWindowsDetailed().catch(() => []);
      const owned = (Array.isArray(detailed) ? detailed : []).filter((entry) => (
        entry &&
        entry.hwnd &&
        !beforeHandles.has(entry.hwnd) &&
        Number(entry.pid) === Number(popupRecord.pid) &&
        TRADE_TITLE_RE.test(String(entry.title || ''))
      ));
      if (owned.length === 1) {
        popupRecord.hwnd = owned[0].hwnd;
        popupRecord.ownershipVerified = true;
        return;
      }
    }
  }

  async handleTradeActionDetected({ autoClose = true, action } = {}) {
    const popup = this.activePopup;
    const boundary = popup?.logBoundary;
    if (boundary && (boundary.streamId ? action?.streamId === boundary.streamId : action?.session === boundary.session) && action.logOffset <= boundary.offset) return false;
    const sequence = this._openSequence;
    // A window that has been open for longer is not about this trade any more. It stays open, and stays ours.
    if (!autoClose || !popup || Date.now() - (popup.openedAt || 0) > AUTO_CLOSE_MS) return false;
    // A whisper can arrive before the first window enumeration completes.
    if (popup.capture) await popup.capture;
    if (this.activePopup !== popup || sequence !== this._openSequence) return false;
    this.activePopup = null;

    if (popup.mode === 'in-overlay' && popup.win && !popup.win.isDestroyed()) {
      await this._returnToGame(popup.win.isFocused(), popup.session);
      try {
        popup.win.close();
        return true;
      } catch {
        return false;
      }
    }
    if (popup.mode === 'external' && popup.ownershipVerified && popup.hwnd && popup.pid && this.winInput) {
      const session = this.winInput.focusSession || 0;
      if (session !== this.winInput.lastOpenedSession || (popup.session ?? session) >= session) {
        if (this.winInput.getForegroundOwner) {
          const windows = await this.winInput.listBrowserWindowsDetailed().catch(() => []);
          const verified = windows.some(row => String(row.hwnd) === String(popup.hwnd)
            && Number(row.pid) === Number(popup.pid) && TRADE_TITLE_RE.test(row.title));
          const front = verified && await this.winInput.getForegroundOwner().catch(() => 'unknown');
          const onTrade = front === String(popup.pid) && TRADE_TITLE_RE.test(await this.winInput.getActiveWindowTitle().catch(() => ''));
          // Bind the native foreground check to the verified process that is
          // actually in front. A reopened overlay invalidates the old ticket.
          if (sequence === this._openSequence && session === (this.winInput.focusSession || 0) && (onTrade || front === String(process.pid))) {
            await this.winInput.focusPoe2(session, Number(front), front === String(popup.pid) ? popup.hwnd : null).catch(() => {});
          }
        } else await this._returnToGame(false, popup.session);
      }
      return this.winInput.closeBrowserWindowHandle(`${popup.hwnd};${popup.pid}`).catch(() => false);
    }
    return false;
  }

  /**
   * Brings the game to the front if the Trade page or the overlay is there now. A player who has gone on to another
   * program is left alone. It happens before the window closes, because then Windows picks the next one by itself.
   */
  async _returnToGame(isTradePageInFront, openedSession) {
    const sequence = this._openSequence;
    const session = this.winInput?.focusSession || 0;
    if (session === this.winInput?.lastOpenedSession && (openedSession ?? session) < session) return;
    const title = String(await this.winInput?.getActiveWindowTitle().catch(() => '') || '').trim();
    if (isTradePageInFront || TRADE_TITLE_RE.test(title) || /poe2 trade/i.test(title) || OVERLAY_TITLE_RE.test(title)) {
      if (sequence === this._openSequence && session === (this.winInput?.focusSession || 0)) await this.winInput?.focusPoe2(session).catch(() => {});
    }
  }

  dispose() {
    this._openSequence++;
    if (this.activePopup && this.activePopup.mode === 'in-overlay' && this.activePopup.win && !this.activePopup.win.isDestroyed()) {
      try {
        this.activePopup.win.close();
      } catch {
        // ignore
      }
    }
    this.activePopup = null;
  }
}

module.exports = {
  OVERLAY_TITLE_RE,
  detectInstalledBrowsers,
  resolveTradeBrowserInfo,
  TradeBrowserManager,
};

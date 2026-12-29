'use strict';

if (!process.versions.electron) require('./helpers/isolated-env');

// This fixture never runs overlay/main.js: no tray, game, clipboard, signing
// or update action is reachable. The shipped preload and page run in Electron.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const ROOT = path.resolve(__dirname, '..');
const exe = process.env.POE2_SMOKE_ELECTRON || path.join(ROOT, 'node_modules/electron/dist/electron.exe');
const fixtureFlag = process.argv.indexOf('--renderer-smoke-fixture');

if (!process.versions.electron) {
  const { test } = require('node:test');
  const { spawn } = require('node:child_process');
  test('real hidden Electron starts the renderer for a candidate and a confirmed character', {
    skip: !fs.existsSync(exe) && 'the local Electron executable is missing',
    timeout: 45000,
  }, async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-renderer-smoke-'));
    const env = { HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir, TEMP: dir, TMP: dir };
    for (const name of ['SystemRoot', 'WINDIR', 'COMSPEC', 'SystemDrive']) {
      if (process.env[name]) env[name] = process.env[name];
    }
    const child = spawn(exe, [__filename, '--renderer-smoke-fixture', dir], {
      cwd: ROOT, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const closed = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
    t.after(async () => {
      if (child.exitCode == null && child.signalCode == null) child.kill();
      await closed.catch(() => {});
      try {
        fs.rmSync(dir, { force: true, recursive: true, maxRetries: 20, retryDelay: 150 });
      } catch (err) {
        if (!['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(err?.code)) throw err;
      }
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', b => { stdout = (stdout + b).slice(-16000); });
    child.stderr.on('data', b => { stderr = (stderr + b).slice(-16000); });
    let timer;
    const limit = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Electron fixture did not exit:\n' + stderr + '\n' + stdout)), 35000);
    });
    const { code, signal } = await Promise.race([closed, limit]).finally(() => clearTimeout(timer));
    assert.equal(code, 0, 'Electron fixture failed (' + (signal || code) + '):\n' + stderr + '\n' + stdout);
    assert.match(stdout, /RENDERER_SMOKE_READY candidate confirmed/);
  });
} else {
  const { app, BrowserWindow, ipcMain, session } = require('electron');
  setup().catch(error => { console.error(error.stack); app.exit(1); });

  async function setup() {
  assert.ok(fixtureFlag >= 0, 'The Electron fixture flag is missing.');
  const profile = process.argv[fixtureFlag + 1];
  console.log('Fixture: booting');
  const catalog = require('../kb/campaign_zones.json');
  const name = 'ChantingNakedInTheWoods';
  const identity = { name, league: 'Standard', className: 'Witch', level: 65 };
  // Check the fixture's own marker before pointing any Electron data at it.
  assert.match(path.basename(profile), /^poe2-renderer-smoke-/);
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  app.setPath('crashDumps', profile);
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('disable-component-update');
  app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
  app.on('window-all-closed', () => {});
  const complaints = [];
  let config, ready, current;
  const interactions = [];
  const belongs = event => current && event.sender === current.webContents;
  ipcMain.on('overlay:renderer-ready', event => { if (belongs(event)) ready = true; });
  ipcMain.on('overlay:set-interactive', (event, active) => { if (belongs(event)) interactions.push(active); });

  async function run() {
    await app.whenReady();
    console.log('Fixture: Electron ready');
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
      (_details, done) => done({ cancel: true }));
    const replies = new Map([
      ['overlay:get-client-config', () => config],
      ['overlay:save-client-config', patch => (config = { ...config, ...patch })],
      ['overlay:get-legal-status', () => ({ accepted: true })],
      ['overlay:get-local-api-url', () => 'http://127.0.0.1:4829'],
      ['overlay:get-local-api-token', () => 'synthetic-renderer-fixture'],
      ['overlay:get-app-version', () => require('../package.json').version],
      ['overlay:get-trade-browsers', () => []],
      ['pob:load-build', () => ({ build: null })],
      ['pob:load-memory', () => ({})],
      ['pob:engine-status', () => ({ available: false })],
      ['pob:status', () => ({ ok: true, installed: false })],
      ['verisium:dialogue-status', () => ({ ok: true, status: {} })],
    ]);
    const preload = path.join(ROOT, 'overlay/preload.js');
    const channels = new Set([...fs.readFileSync(preload, 'utf8').matchAll(/\binvoke\('([^']+)'/g)].map(m => m[1]));
    for (const ch of new Set([...channels, ...replies.keys()])) {
      ipcMain.handle(ch, (event, ...args) => {
        assert.ok(belongs(event), 'IPC outside the isolated renderer fixture');
        // Explicitly fail if startup attempts a real-world action.
        if (/clipboard|capture|install-public-update|revert-public-release|open-external|scan-.*log|chat-command/.test(ch)) {
          complaints.push('Unexpected side effect requested: ' + ch);
          return { ok: false };
        }
        return replies.get(ch)?.(...args) ?? { ok: false, error: 'Not used in this startup fixture.' };
      });
    }
    for (const confirmed of [false, true]) {
      const label = confirmed ? 'confirmed' : 'candidate';
      ready = false;
      interactions.length = 0;
      config = { autoCheckUpdatesAndGuides: false,
        autoCharacter: { ...identity, identityConfirmed: confirmed, ...(confirmed ? { furthestAct: 'Endgame' } : {}) },
        hotkeys: {}, hud: {}, hudLayout: {}, hudVisibility: {}, zoneGuideOptions: { enabled: true, autoMinimizeInTown: false },
        slimMode: true,
      };
      const win = new BrowserWindow({ show: false, webPreferences: { preload, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
      current = win;
      console.log('Fixture: hidden ' + label + ' window');
      const web = win.webContents;
      win.on('show', () => complaints.push(label + ': an Electron window became visible'));
      web.on('render-process-gone', (_event, details) => complaints.push(label + ': renderer exited ' + details.reason));
      web.on('console-message', (event, level, message) => {
        const data = typeof level === 'object' ? level : typeof message === 'string' ? { level, message } : event;
        if (data.level >= 3 || data.level === 'error' || /Startup init failed|Uncaught|unhandled rejection/i.test(data.message || '')) {
          complaints.push(label + ': ' + data.message);
        }
      });
      await win.loadURL('about:blank');
      console.log('Fixture: ' + label + ' bootstrap loaded');
      web.debugger.attach('1.3');
      web.debugger.on('message', (_event, method, params) => {
        if (method === 'Runtime.exceptionThrown') complaints.push(label + ': ' + (params.exceptionDetails.exception?.description || params.exceptionDetails.text));
      });
      await web.debugger.sendCommand('Runtime.enable');
      await web.debugger.sendCommand('Page.enable');
      await web.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: [
        `window.fetch = async input => {
          const pathname = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;
          if (pathname === '/api/settings') return new Response('{}', {status:503});
          const value = pathname === '/api/campaign/zones' ? ${JSON.stringify({zones:catalog.zones, extraBosses:catalog.extraBosses})}
            : pathname === '/api/providers' ? {providers:[]} : {ok:true,entries:[],warnings:[],answers:[]};
          return new Response(JSON.stringify(value), {headers:{'Content-Type':'application/json'}});
        };`,
        "window.EventSource = class { addEventListener() {} close() {} };",
        "window.fixtureErrors=[]; window.addEventListener('error', e => window.fixtureErrors.push(String(e.error || e.message)));",
        "window.addEventListener('unhandledrejection', e => window.fixtureErrors.push(String(e.reason)));",
      ].join('\n') });
      const start = performance.now();
      console.log('Fixture: loading ' + label + ' renderer');
      const load = win.loadFile(path.join(ROOT, 'overlay/renderer/index.html'));
      const until = async (check, hint, ms = 5000, started = performance.now()) => {
        while (!await check()) {
          assert.deepEqual(complaints, []);
          assert.ok(performance.now() - started < ms, label + ': ' + hint);
          await delay(25);
        }
      };
      await Promise.all([load, until(() => ready, 'overlay:renderer-ready did not arrive within 10 seconds', 10000, start)]);
      console.log('Fixture: ' + label + ' renderer sent ready');
      assert.equal(await web.executeJavaScript('state.hubSettings === null'), true, 'Hub settings must still be null');
      assert.equal(await web.executeJavaScript('state.autoCharacter?.name'), name);
      assert.equal(await web.executeJavaScript('state.autoCharacterUnverified'), !confirmed);
      web.send('overlay:zone-changed', { zone: 'Clearfell Encampment' });
      await until(() => web.executeJavaScript("document.getElementById('zone-widget-name').textContent === 'Clearfell Encampment'"), 'Zone Guide did not render');
      const minimize = () => web.executeJavaScript("document.querySelector('#zone-minimize-btn').dispatchEvent(new MouseEvent('mousedown',{button:0,bubbles:true}))");
      assert.equal(await web.executeJavaScript('state.zoneHudManualMinimized'), false);
      await minimize();
      assert.equal(await web.executeJavaScript('state.zoneHudManualMinimized'), true);
      await minimize();
      assert.equal(await web.executeJavaScript('state.zoneHudManualMinimized'), false);
      if (!confirmed) {
        // The Public edition confirms identity from a game-log observation.
        web.send('overlay:character-updated', { ...identity, identityConfirmed: true });
        await until(() => web.executeJavaScript('state.autoCharacterUnverified === false'), 'the confirmed identity event was not handled');
      }
      assert.equal(await web.executeJavaScript("document.getElementById('modal-shell').classList.contains('hidden')"), true);
      interactions.length = 0;
      web.send('overlay:open-drawer', { tab: 'ask' });
      await until(() => interactions.includes(true), 'opening the drawer did not enable interaction');
      assert.equal(await web.executeJavaScript("document.getElementById('modal-shell').classList.contains('hidden')"), false);
      assert.deepEqual(await web.executeJavaScript('window.fixtureErrors'), []);
      assert.deepEqual(complaints, []);
      assert.equal(win.isVisible(), false);
      win.destroy();
      current = null;
    }
    console.log('RENDERER_SMOKE_READY candidate confirmed');
    app.exit(0);
  }
  await run();
  }
}

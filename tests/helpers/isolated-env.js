'use strict';

// Every test process loads this before any app module. It keeps tests away from the real user
// profile, the player's real agent inbox, their API keys, and the internet.
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-test-env-'));
const home = path.join(root, 'home');
const inboxDir = path.join(root, 'inbox');
const answersDir = path.join(root, 'answers');
// Without a Local AppData folder in its home, PowerShell writes its cache into the current directory, the repository.
for (const dir of [path.join(home, 'Documents'), path.join(home, 'AppData', 'Local'), inboxDir, answersDir]) fs.mkdirSync(dir, { recursive: true });

// APPDATA, LOCALAPPDATA and Program Files stay as they are: tests that need a real Path of
// Building 2 only look for its install folder there and skip when it is missing.
Object.assign(process.env, {
  USERPROFILE: home,
  HOME: home,
  POE2_AGENT_INBOX_DIR: inboxDir,
  POE2_AGENT_ANSWERS_DIR: answersDir,
});
if (process.platform === 'win32') {
  process.env.HOMEDRIVE = path.parse(home).root.replace(/[\\/]+$/, '');
  process.env.HOMEPATH = home.slice(process.env.HOMEDRIVE.length);
}
// The app also finds Documents through these, so they must not point at the real OneDrive.
for (const key of ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial']) process.env[key] = path.join(home, 'OneDrive');
for (const key of [
  'GEMINI_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'XAI_API_KEY', 'OPENROUTER_API_KEY',
  'POE2_ALLOW_ENV_KEYS', 'POE2_LOCAL_AUTH_TOKEN', 'POE2_LEAGUE', 'OLLAMA_BASE_URL', 'PORT',
]) delete process.env[key];

function isLocalHost(host) {
  const h = String(host || 'localhost').toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '::1' || /^(?:::ffff:)?127\.\d+\.\d+\.\d+$/.test(h);
}

// fetch, http, https, tls and net all open their connections through this one method.
const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function connectLocalOnly(...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const isOptions = first !== null && typeof first === 'object';
  const isPipe = isOptions ? Boolean(first.path) : (typeof first === 'string' && !/^\d+$/.test(first));
  const host = isOptions ? first.host : (typeof args[1] === 'string' ? args[1] : '');
  if (isPipe || isLocalHost(host)) return realConnect.apply(this, args);
  const err = new Error(`Blocked by tests/helpers/isolated-env.js: tests may not connect to ${host}. Inject a fake client instead.`);
  err.code = 'ERR_TEST_NETWORK_BLOCKED';
  process.nextTick(() => this.destroy(err));
  return this;
};

process.on('exit', () => {
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* a locked temp file is harmless */ }
});

module.exports = { root, home, inboxDir, answersDir, isLocalHost };

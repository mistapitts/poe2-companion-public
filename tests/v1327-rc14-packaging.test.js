'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { builtinModules } = require('node:module');
const isolated = require('./helpers/isolated-env');

const { createLocalHubServer } = require('../hub/server');
const { getBuildPlannerDir } = require('../overlay/build-planner-export');
const { provisionElectron } = require('../scripts/provision-electron');
const { DOWNLOAD_ALIASES } = require('../scripts/verify-dist-signatures');

const F_ROOT = path.resolve(__dirname, '..');
const F_MODULES = path.join(F_ROOT, 'node_modules');
const F_HELPER = path.join(__dirname, 'helpers', 'isolated-env.js');
const fPkg = JSON.parse(fs.readFileSync(path.join(F_ROOT, 'package.json'), 'utf8'));
const fRead = (rel) => fs.readFileSync(path.join(F_ROOT, rel), 'utf8');

function fTempDir(t) {
  const dir = fs.mkdtempSync(path.join(isolated.root, 'packaging-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fSetEnv(t, values) {
  for (const [key, value] of Object.entries(values)) {
    const before = process.env[key];
    t.after(() => { if (before === undefined) delete process.env[key]; else process.env[key] = before; });
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
}

function fWrite(root, rel, content) {
  const target = path.join(root, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

// ---------------------------------------------------------------------------
// Test isolation
// ---------------------------------------------------------------------------

test('RC14 every test file loads the isolation helper before any app code', () => {
  const builtins = new Set(builtinModules);
  const files = fs.readdirSync(__dirname).filter((f) => f.endsWith('.test.js'));
  assert.ok(files.length > 40);
  for (const file of files) {
    const src = fs.readFileSync(path.join(__dirname, file), 'utf8');
    // The argument may also be an expression such as path.join(ROOT, 'hub', ...).
    const firstLoaded = [...src.matchAll(/\brequire\(\s*(?:'([^']+)'|"([^"]+)"|([^)'"]+))/g)]
      .map((m) => m[1] || m[2] || m[3])
      .find((id) => !builtins.has(id.replace(/^node:/, '')) && !id.startsWith('node:'));
    assert.equal(firstLoaded, './helpers/isolated-env', `${file} must require ./helpers/isolated-env before anything else`);
  }
});

test('RC14 a hub whose settings name no inbox stays inside the private test home', async (t) => {
  const dataDir = fTempDir(t);
  fSetEnv(t, { POE2_AGENT_INBOX_DIR: undefined, POE2_AGENT_ANSWERS_DIR: undefined });
  assert.equal(os.homedir(), isolated.home);
  const { agentInbox } = createLocalHubServer({ dataDir });
  t.after(() => agentInbox.stopWatching());
  const insideHome = (dir) => !path.relative(isolated.home, dir).startsWith('..') && !path.isAbsolute(path.relative(isolated.home, dir));
  for (const dir of [agentInbox.inboxDir, agentInbox.questionsDir, agentInbox.answersDir]) {
    assert.ok(insideHome(dir), `${dir} is outside the private test home`);
  }
  assert.ok(fs.existsSync(path.join(agentInbox.inboxDir, 'AGENT_INSTRUCTIONS.md')), 'The hub really wrote to its default inbox');
});

test('RC14 tests can reach localhost but not the internet', async (t) => {
  const server = http.createServer((_req, res) => res.end('ok'));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), 'ok');

  for (const url of ['https://api.openai.com/v1/models', 'http://192.0.2.1/', 'https://www.pathofexile.com/api/trade2/data/stats']) {
    await assert.rejects(fetch(url), (err) => err.cause?.code === 'ERR_TEST_NETWORK_BLOCKED', url);
  }
  const httpError = await new Promise((resolve) => http.get('http://example.com/').on('error', resolve));
  assert.equal(httpError.code, 'ERR_TEST_NETWORK_BLOCKED');
});

test('RC14 one test file run on its own gets a private home that is removed afterwards', (t) => {
  const dir = fTempDir(t);
  fWrite(dir, 'probe.js', `
    require(${JSON.stringify(F_HELPER)});
    const { getDefaultInboxDir } = require(${JSON.stringify(path.join(F_ROOT, 'hub', 'agent-inbox.js'))});
    console.log(JSON.stringify({ home: require('os').homedir(), inbox: getDefaultInboxDir(), key: process.env.OPENAI_API_KEY || '' }));
  `);
  const callerHome = path.join(dir, 'caller-home');
  const res = spawnSync(process.execPath, [path.join(dir, 'probe.js')], {
    encoding: 'utf8',
    env: { ...process.env, USERPROFILE: callerHome, HOME: callerHome, OPENAI_API_KEY: 'caller-key' },
  });
  assert.equal(res.status, 0, res.stderr);
  const seen = JSON.parse(res.stdout);
  assert.notEqual(seen.home, callerHome);
  assert.notEqual(seen.home, isolated.home);
  assert.ok(seen.inbox.startsWith(seen.home));
  assert.equal(seen.key, '');
  assert.equal(fs.existsSync(seen.home), false, 'The temporary home must be removed on exit');
});

// ---------------------------------------------------------------------------
// Electron runtime
// ---------------------------------------------------------------------------

// Electron's real installer, without the runtime it would normally have downloaded.
function fElectronPackage(t) {
  const electronDir = path.join(fTempDir(t), 'electron');
  for (const file of ['install.js', 'package.json', 'checksums.json']) {
    fWrite(electronDir, file, fs.readFileSync(path.join(F_MODULES, 'electron', file)));
  }
  fSetEnv(t, {
    NODE_PATH: F_MODULES,
    ELECTRON_INSTALL_PLATFORM: 'win32',
    ELECTRON_OVERRIDE_DIST_PATH: undefined,
    electron_config_cache: path.join(electronDir, 'cache'),
  });
  return electronDir;
}

test('RC14 provisioning Electron does nothing when the runtime is already installed', (t) => {
  const electronDir = fElectronPackage(t);
  fSetEnv(t, { ELECTRON_MIRROR: 'http://127.0.0.1:9/' });
  const { version } = JSON.parse(fs.readFileSync(path.join(electronDir, 'package.json'), 'utf8'));
  fWrite(electronDir, 'dist/version', version);
  fWrite(electronDir, 'dist/electron.exe', 'runtime');
  fWrite(electronDir, 'path.txt', 'electron.exe');
  assert.equal(provisionElectron({ electronDir, stdio: 'ignore' }), path.join(electronDir, 'dist', 'electron.exe'));
  assert.equal(fs.existsSync(path.join(electronDir, 'cache')), false, 'Nothing may be downloaded');
});

test('RC14 provisioning Electron fails with a clear message when offline or stalled', async (t) => {
  const electronDir = fElectronPackage(t);
  fSetEnv(t, { ELECTRON_MIRROR: 'http://127.0.0.1:9/' });
  assert.throws(() => provisionElectron({ electronDir, stdio: 'ignore' }), /Could not download the Electron runtime/);

  const silent = net.createServer(() => {});
  await new Promise((resolve) => silent.listen(0, '127.0.0.1', resolve));
  t.after(() => silent.close());
  process.env.ELECTRON_MIRROR = `http://127.0.0.1:${silent.address().port}/`;
  assert.throws(() => provisionElectron({ electronDir, stdio: 'ignore', timeoutMs: 1500 }), /did not finish within 2 seconds/);

  assert.throws(() => provisionElectron({ electronDir: path.join(electronDir, 'missing') }), /Run "npm ci" first/);
});

test('RC14 npm test and CI provision Electron before the parallel tests start', () => {
  const script = fPkg.scripts.test;
  assert.match(script, /^node scripts\/provision-electron\.js && node --require \.\/tests\/helpers\/isolated-env\.js --test tests\/\*\.test\.js$/);
  assert.match(fPkg.scripts['provision:electron'], /scripts\/provision-electron\.js/);
  const steps = [...fRead('.github/workflows/ci.yml').matchAll(/- run: (.+)/g)].map((m) => m[1].trim());
  assert.ok(steps.indexOf('npm ci') < steps.indexOf('npm run provision:electron'));
  assert.ok(steps.includes('npm run provision:electron') && steps.indexOf('npm run provision:electron') < steps.indexOf('npm test'));
});

// ---------------------------------------------------------------------------
// Launch identity and publishing
// ---------------------------------------------------------------------------

test('RC14 npm start launches the package folder and keeps the data folder packaged users have', () => {
  assert.equal(fPkg.scripts.start, 'electron .');
  assert.ok(fs.existsSync(path.join(F_ROOT, fPkg.main)));
  // Electron names the data folder after productName, or name when there is none. Adding a
  // top-level productName would move every existing user's settings and builds.
  assert.equal(fPkg.productName ?? fPkg.name, 'poe2-companion-public');
  assert.equal(fPkg.build.extraMetadata, undefined);
  assert.ok(fRead('docs/PRIVACY_NOTICE.md').includes(`%APPDATA%\\${fPkg.name}`));
});

test('RC14 dist:win never publishes, even in CI on a release tag', () => {
  const command = fPkg.scripts['dist:win'].split('&&').map((s) => s.trim()).find((s) => s.startsWith('electron-builder '));
  const isPublishing = (args) => {
    const probe = `
      const { createYargs, configureBuildCommand, normalizeOptions } = require('electron-builder/out/builder');
      const { PublishManager } = require('app-builder-lib/out/publish/PublishManager');
      const options = normalizeOptions(configureBuildCommand(createYargs()).parse(${JSON.stringify(args)}));
      const packager = { cancellationToken: {}, onAfterPack() {}, onArtifactCreated() {} };
      process.stdout.write('PUBLISH=' + new PublishManager(packager, options).isPublish);
    `;
    const res = spawnSync(process.execPath, ['-e', probe], {
      cwd: F_ROOT,
      encoding: 'utf8',
      env: { ...process.env, CI: 'true', GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'push', GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v1.3.27' },
    });
    const answer = res.stdout.match(/PUBLISH=(true|false)/);
    assert.ok(answer, res.stderr);
    return answer[1] === 'true';
  };
  assert.equal(isPublishing(['--win', 'nsis', 'portable', 'zip']), true, 'electron-builder publishes from tagged CI by default');
  assert.equal(isPublishing(command.split(/\s+/).slice(1)), false);
});

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

test('RC14 the documents match the real requirements, file names and export folder', () => {
  const readme = fRead('README.md');
  const contributing = fRead('CONTRIBUTING.md');
  const minimumNode = JSON.parse(fRead('node_modules/electron/package.json')).engines.node.replace(/[^\d.]/g, '');
  for (const [name, text] of [['README.md', readme], ['CONTRIBUTING.md', contributing]]) {
    assert.ok(text.includes(`${minimumNode} or newer`), `${name} must name Node.js ${minimumNode}`);
  }
  for (const alias of Object.keys(DOWNLOAD_ALIASES)) assert.ok(readme.includes(`\`${alias}\``), alias);
  for (const script of [...`${readme}\n${contributing}`.matchAll(/npm run ([\w:]+)/g)].map((m) => m[1])) {
    assert.ok(fPkg.scripts[script], `npm run ${script} is documented but does not exist`);
  }

  const exportFolder = path.basename(getBuildPlannerDir());
  const terms = fRead('docs/TERMS_OF_USE.md');
  const privacy = fRead('docs/PRIVACY_NOTICE.md');
  for (const text of [readme, terms, privacy]) {
    assert.match(text, new RegExp(`Documents[\\\\/]${exportFolder}`));
    assert.match(text, /copy .{0,60}into the game's BuildPlanner folder yourself/);
  }
  assert.doesNotMatch(terms, /you may select a folder/);
  for (const text of [readme, privacy]) assert.match(text, /AI answer/);
});

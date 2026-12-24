'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const isolated = require('./helpers/isolated-env');

const { startMainApp } = require('./helpers/main-app');
const { adoptOldSourceData } = require('../overlay/old-source-data');
const { makeLegalAcceptance } = require('../overlay/legal-consent');

const publicConfig = (more = {}) => ({ legalAcceptance: makeLegalAcceptance(true, '1.3.26'), ...more });

/** An app folder pair on disk, with only the four calls the module uses. */
function folders(t, { packaged = false, old = {}, current = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(isolated.root, 'source-start-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const paths = { appData: dir, userData: path.join(dir, 'poe2-companion-public') };
  const write = (root, files) => {
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(root, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
    }
  };
  write(path.join(dir, 'Electron'), old);
  fs.mkdirSync(paths.userData);
  write(paths.userData, current);
  const list = (root) => fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
    .map((e) => path.relative(root, path.join(e.parentPath, e.name)).replaceAll('\\', '/')).sort();
  return {
    app: { isPackaged: packaged, getPath: (name) => paths[name], setPath: (name, target) => { paths[name] = target; } },
    old: path.join(dir, 'Electron'),
    current: path.join(dir, 'poe2-companion-public'),
    paths,
    list,
    read: (name) => fs.readFileSync(path.join(dir, 'poe2-companion-public', name), 'utf8'),
  };
}
const OLD_FILES = {
  'overlay-config.json': publicConfig({ pauseKey: 'space' }),
  'builds/Hero.json': '{"characterName":"Hero"}',
  'data/settings.json': '{"encryptedApiKeys":{"openai":"c2VhbGVk"}}',
  'diagnostic-events.json': '[]',
  'Local State': '{"os_crypt":{"encrypted_key":"key"}}',
  'Local Storage/leveldb/000003.log': 'chats',
  'GPUCache/data_0': 'cache',
};

test('RC14 the first "npm start" after the update finds the character, settings and consent of earlier source runs', async (t) => {
  const app = await startMainApp(t, {
    packaged: false,
    oldSourceData: {
      'builds/Hero.json': { characterName: 'Hero', className: 'Sorceress', level: 80, saveRev: 3, parserVersion: 2, pobQuestBuffs: [], equipped: {}, skills: [] },
      'data/settings.json': { league: 'Hardcore', aiMode: 'agent-inbox' },
    },
  });
  assert.equal((await app.invoke('pob:load-build', 'Hero')).build.level, 80);
  assert.equal(app.readConfig().legalAcceptance.accepted, true, 'The terms are not asked for a second time');
  assert.equal(JSON.parse(fs.readFileSync(path.join(app.userData, 'data', 'settings.json'), 'utf8')).league, 'Hardcore');
  assert.ok(fs.existsSync(path.join(app.dir, 'appdata', 'Electron', 'builds', 'Hero.json')), 'The old folder is only read');
});

test('RC14 old source data is copied complete, without the caches, and the old folder stays as it was', (t) => {
  const f = folders(t, { old: OLD_FILES, current: { 'Local State': 'made by this start', lockfile: '' } });
  adoptOldSourceData(f.app);
  assert.deepEqual(f.list(f.current), ['Local State', 'Local Storage/leveldb/000003.log', 'builds/Hero.json', 'data/settings.json', 'diagnostic-events.json', 'lockfile', 'overlay-config.json']);
  assert.equal(f.read('Local State'), OLD_FILES['Local State'], 'Without its key the saved API keys could not be read');
  assert.equal(f.paths.userData, f.current);
  assert.deepEqual(f.list(f.old), Object.keys(OLD_FILES).sort());
});

test('RC14 old source data never replaces data the app already has, and other programs\' data is left alone', (t) => {
  const otherApp = { ...OLD_FILES, 'overlay-config.json': { hotkeys: {} } };
  for (const [name, options] of Object.entries({
    'installed app': { packaged: true, old: OLD_FILES },
    'settings already there': { old: OLD_FILES, current: { 'overlay-config.json': '{}' } },
    'builds already there': { old: OLD_FILES, current: { 'builds/Mage.json': '{}' } },
    'folder of another program': { old: otherApp },
    'unreadable settings': { old: { ...OLD_FILES, 'overlay-config.json': '{ broken' } },
    'no earlier source run': {},
  })) {
    const f = folders(t, options);
    const before = f.list(f.current);
    adoptOldSourceData(f.app);
    assert.deepEqual([f.list(f.current), f.paths.userData], [before, f.current], name);
  }
});

test('RC14 when old source data cannot be copied it is used where it is, and the next start tries again', (t) => {
  for (const [call, name] of [['cpSync', 'data'], ['renameSync', 'overlay-config.json']]) {
    const f = folders(t, { old: OLD_FILES });
    const real = fs[call];
    const warn = t.mock.method(console, 'warn', () => {});
    const broken = t.mock.method(fs, call, (from, ...rest) => {
      if (path.basename(from) === name) throw Object.assign(new Error('EBUSY: locked'), { code: 'EBUSY' });
      return real(from, ...rest);
    });
    adoptOldSourceData(f.app);
    assert.equal(f.paths.userData, f.old, call);
    assert.deepEqual(f.list(f.current), [], 'Nothing half copied stays behind');
    assert.equal(warn.mock.callCount(), 1);
    broken.mock.restore();
    warn.mock.restore();

    f.paths.userData = f.current;
    adoptOldSourceData(f.app);
    assert.equal(f.paths.userData, f.current);
    assert.equal(f.read('builds/Hero.json'), OLD_FILES['builds/Hero.json']);
  }
});

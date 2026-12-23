'use strict';

// A small but complete Windows build: source tree, unpacked app, installer, portable app and .zip.
// Shared by the release-verification tests, which are split over several files so they run in parallel.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const isolated = require('./isolated-env');

const asar = require('@electron/asar');
const { verifyRelease } = require('../../scripts/verify-dist-signatures');

const F_ROOT = path.resolve(__dirname, '..', '..');
const F_MODULES = path.join(F_ROOT, 'node_modules');
const F_SEVEN_ZIP = path.join(F_MODULES, 'electron-winstaller', 'vendor', '7z.exe');
const fPkg = JSON.parse(fs.readFileSync(path.join(F_ROOT, 'package.json'), 'utf8'));

function fTempDir(t) {
  const dir = fs.mkdtempSync(path.join(isolated.root, 'release-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fWrite(root, rel, content) {
  const target = path.join(root, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

function fRun7z(args, cwd) {
  const res = spawnSync(F_SEVEN_ZIP, args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stdout + res.stderr);
}

function fPackInstaller(release, name, fromDir = release.unpacked) {
  const payload = path.join(release.root, 'payload.7z');
  fs.rmSync(payload, { force: true });
  fRun7z(['a', '-t7z', payload, '.'], fromDir);
  fs.writeFileSync(path.join(release.dist, name), Buffer.concat([Buffer.from(`${name} stub`), fs.readFileSync(payload), Buffer.from('trailer')]));
}

function fPackZip(release, fromDir = release.unpacked) {
  const zip = path.join(release.dist, release.names.zip);
  fs.rmSync(zip, { force: true });
  fRun7z(['a', '-tzip', zip, '.'], fromDir);
}

/** @electron/asar resolves before the last files are in the archive. Its header, which is complete by then, says how long it will be. */
async function fWaitForArchive(archive) {
  const { header, headerSize } = asar.getRawHeader(archive);
  const packedSize = ({ files, size, unpacked }) => (files ? Object.values(files).reduce((sum, entry) => sum + packedSize(entry), 0) : unpacked ? 0 : size);
  const expected = 8 + headerSize + packedSize(header);
  const deadline = Date.now() + 10_000;
  while (fs.statSync(archive).size < expected) {
    assert.ok(Date.now() < deadline, `${archive} was not completed`);
    await sleep(5);
  }
}

async function fPackAsar(release, { edit = () => {}, unpackDir = '{overlay/pob-headless,overlay/win-helper}' } = {}) {
  const staging = path.join(release.root, 'staging');
  fs.rmSync(staging, { recursive: true, force: true });
  fs.rmSync(path.join(release.root, 'packed'), { recursive: true, force: true });
  for (const rel of ['overlay', 'hub', 'kb', 'docs', 'LICENSE', 'THIRD_PARTY_NOTICES.txt']) {
    fs.cpSync(path.join(release.root, rel), path.join(staging, rel), { recursive: true });
  }
  // electron-builder may nest a dependency elsewhere and drops build-only package.json fields.
  fs.cpSync(path.join(release.root, 'node_modules/express'), path.join(staging, 'node_modules/express'), { recursive: true });
  fs.cpSync(path.join(release.root, 'node_modules/bytes'), path.join(staging, 'node_modules/express/node_modules/bytes'), { recursive: true });
  const { scripts, devDependencies, build, ...metadata } = JSON.parse(fs.readFileSync(path.join(release.root, 'package.json'), 'utf8'));
  fWrite(staging, 'package.json', JSON.stringify(metadata, null, 2));
  fWrite(staging, 'node_modules/express/package.json', JSON.stringify({ name: 'express', version: '4.21.2' }));
  edit(staging);
  // Packed next door and copied, because @electron/asar may still have the file open.
  const packed = path.join(release.root, 'packed');
  const resources = path.join(release.unpacked, 'resources');
  fs.rmSync(path.join(resources, 'app.asar.unpacked'), { recursive: true, force: true });
  await asar.createPackageWithOptions(staging, path.join(packed, 'app.asar'), { unpackDir });
  await fWaitForArchive(path.join(packed, 'app.asar'));
  fs.cpSync(packed, resources, { recursive: true });
}

async function fBuildRelease(t) {
  const root = fTempDir(t);
  const { version, build: { productName } } = fPkg;
  const release = {
    root,
    dist: path.join(root, 'dist'),
    unpacked: path.join(root, 'dist', 'win-unpacked'),
    names: { setup: `${productName} Setup ${version}.exe`, portable: `${productName} ${version}.exe`, zip: `${productName}-${version}-win.zip` },
    app: `${productName}.exe`,
  };
  fWrite(root, 'package.json', JSON.stringify(fPkg));
  fWrite(root, 'package-lock.json', JSON.stringify({ packages: {
    '': {},
    'node_modules/express': { version: '4.21.2' },
    'node_modules/bytes': { version: '3.1.2' },
    'node_modules/electron': { version: '45.8.2', dev: true },
  } }));
  for (const [rel, text] of Object.entries({
    'overlay/main.js': '// main', 'overlay/pob-headless/pob_worker.lua': '-- worker', 'overlay/win-helper/Poe2WinHelper.cs': '// helper source',
    'overlay/win-helper/poe2-win-helper.exe': 'signed helper', 'hub/server.js': '// hub', 'kb/manifest.json': '{}', 'docs/TERMS_OF_USE.md': 'terms',
    LICENSE: 'MIT', 'THIRD_PARTY_NOTICES.txt': 'notices',
    'node_modules/express/package.json': JSON.stringify({ name: 'express', version: '4.21.2', scripts: { test: 'mocha' } }),
    'node_modules/express/index.js': '// express',
    'node_modules/bytes/package.json': JSON.stringify({ name: 'bytes', version: '3.1.2' }), 'node_modules/bytes/index.js': '// bytes',
  })) fWrite(root, rel, text);

  const runtime = { LICENSE: 'electron license', 'LICENSES.chromium.html': '<html>', 'ffmpeg.dll': 'ffmpeg 45', 'locales/en-US.pak': 'en' };
  for (const [rel, text] of Object.entries({ ...runtime, version: '45.8.2', 'electron.exe': 'electron', 'resources/default_app.asar': 'default' })) {
    fWrite(root, `node_modules/electron/dist/${rel}`, text);
  }
  for (const [rel, text] of Object.entries(runtime)) fWrite(release.unpacked, rel === 'LICENSE' ? 'LICENSE.electron.txt' : rel, text);
  fWrite(release.unpacked, release.app, 'signed app');
  await fPackAsar(release);
  fPackZip(release);
  // Added after the .zip, as electron-builder does.
  fWrite(release.unpacked, 'resources/elevate.exe', 'signed elevate');
  fPackInstaller(release, release.names.setup);
  fPackInstaller(release, release.names.portable);
  // Builds of older versions stay in dist and are ignored.
  fWrite(release.dist, `${productName} 1.3.26.exe`, 'old');
  fWrite(release.dist, `${productName} Setup 1.3.26.exe`, 'old');
  fWrite(release.dist, `${productName}-1.3.26-win.zip`, 'old');
  return release;
}

function fVerify(release, options = {}) {
  return verifyRelease({
    rootDir: release.root,
    sevenZip: F_SEVEN_ZIP,
    checkSignature: () => 'STATUS=Valid SUBJECT=CN=Release Publisher',
    log: () => {},
    ...options,
  });
}

const fNoSevenZip = !fs.existsSync(F_SEVEN_ZIP) && 'needs the 7-Zip that npm ci installs on Windows';

module.exports = { F_MODULES, F_ROOT, F_SEVEN_ZIP, fBuildRelease, fNoSevenZip, fPackAsar, fPackInstaller, fPackZip, fPkg, fTempDir, fVerify, fWrite };

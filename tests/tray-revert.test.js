require('./helpers/isolated-env');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolvePreviousStableRelease, createReleaseInstaller, readInstallerInfo, streamInstallerDownload } = require('../overlay/tray-revert');

const base = 'https://github.com/mistapitts/poe2-companion-public/releases';
const api = 'https://api.github.com/repos/mistapitts/poe2-companion-public/releases';
const url = version => base + '/download/v' + version + '/PoE2-Companion-Setup.exe';
const row = (version, patch = {}) => ({ tag_name: 'v' + version,
  assets: [{ name: 'PoE2-Companion-Setup.exe', browser_download_url: url(version) }], ...patch });

test('Public release discovery uses only the official stable setup and ignores broken or yanked versions', async () => {
  const rows = [row('2.0.0'), row('1.3.29'), row('1.3.28', { draft: true }), row('1.3.27', { prerelease: true }),
    row('1.3.26', { name: '[Yanked] 1.3.26' }), row('1.3.25', { body: '<!-- poe2-companion: broken -->' }),
    row('1.3.24', { assets: [{ name: 'PoE2-Companion-Setup.exe', browser_download_url: 'https://invalid.example/setup.exe' }] }), row('1.3.23')];
  const fetchImpl = async (endpoint, options) => {
    assert.equal(endpoint, api + '?per_page=30');
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal);
    return Response.json(rows);
  };
  assert.deepEqual(await resolvePreviousStableRelease({ currentVersion: '1.3.29', fetchImpl }),
    { version: '1.3.23', installerUrl: url('1.3.23'), page: base + '/tag/v1.3.23' });
});

function make(overrides = {}) {
  const log = [];
  const fake = {
    currentVersion: () => '1.3.29', canUseSettings: () => false, platform: 'win32', portable: () => false,
    fetchImpl: async ep => { log.push(['lookup', ep]); return Response.json(ep.includes('?') ? [row('1.3.28')] : row('1.3.30')); },
    dialog: { showErrorBox(_title, detail) { log.push(['error', detail]); },
      async showMessageBox(options) { log.push(['prompt', options.defaultId]); return { response: 0 }; } },
    makeTemp: () => 'synthetic-workdir', cleanup: () => log.push(['cleanup']),
    download: async url => { log.push(['download', url.href]); },
    readInfo: () => 'Valid|CN=Randall Pitts|1.3.28', openInstaller: async () => { log.push(['installer']); return { ok: true }; },
    openBrowser: async url => { log.push(['browser', url]); },
  };
  return { ...createReleaseInstaller({ ...fake, ...overrides }), log };
}
test('only tray can work before agreement, and every revert requires native confirmation', async () => {
  const run = make();
  assert.equal((await run.revertFromSettings({ fromTray: true })).ok, false);
  assert.equal((await run.updateFromSettings('1.3.30', { fromTray: true })).ok, false);
  assert.deepEqual(run.log, []);
  const revert = run.revertFromTray();
  assert.equal((await run.revertFromTray()).ok, false, 'concurrent action cannot reach network');
  assert.equal((await revert).ok, true);
  assert.deepEqual(run.log.map(e => e[0]), ['lookup', 'prompt', 'download', 'installer']);
  assert.equal(run.log[1][1], 1, 'Cancel is the default');
  const cancel = make({ dialog: { showMessageBox: async () => ({ response: 1 }) } });
  assert.equal((await cancel.revertFromTray()).cancelled, true);
  assert.equal(cancel.log.some(e => e[0] === 'download'), false);
  assert.match(fs.readFileSync(path.join(__dirname, '../overlay/main.js'), 'utf8'), /label: 'Revert to Previous Version\.\.\.'/);
});
test('both entry points reject broken metadata and the installer verifies publisher and version', async () => {
  const broken = make({ canUseSettings: () => true, fetchImpl: async endpoint =>
    Response.json(endpoint.includes('?') ? [row('1.3.28', { broken: true })] : row('1.3.30', { yanked: true })) });
  assert.equal((await broken.revertFromTray()).ok, false);
  assert.equal((await broken.revertFromSettings()).ok, false);
  assert.equal((await broken.updateFromSettings('1.3.30')).ok, false);
  assert.ok(broken.log.every(e => e[0] !== 'download'));
  for (const signed of ['NotSigned||1.3.28', 'Valid|CN=Unknown|1.3.28', 'Valid|CN=Randall Pitts|1.3.27']) {
    const invalid = make({ readInfo: () => signed });
    assert.equal((await invalid.revertFromTray()).ok, false);
    assert.equal(invalid.log.some(e => e[0] === 'installer'), false);
    assert.ok(invalid.log.some(e => e[0] === 'cleanup'));
  }
  const update = make({ canUseSettings: () => true, readInfo: () => 'Valid|CN=Randall Pitts|1.3.30.0' });
  assert.equal((await update.updateFromSettings('1.3.28')).ok, false);
  assert.equal((await update.updateFromSettings('1.3.30')).ok, true);
});
test('portable rollback opens a stable release page, never a setup file', async () => {
  const run = make({ portable: () => true });
  assert.equal((await run.revertFromTray()).code, 'PORTABLE_COPY');
  assert.deepEqual(run.log.find(e => e[0] === 'browser'), ['browser', base + '/tag/v1.3.28']);
  assert.equal(run.log.some(e => e[0] === 'download' || e[0] === 'installer'), false);
});
test('the downloader blocks redirects outside the approved GitHub asset origins', async () => {
  let calls = 0;
  await assert.rejects(streamInstallerDownload(new URL(url('1.3.28')), 'unused.tmp', {
    fetchImpl: async () => { calls++; return new Response(null, { status: 302, headers: { Location: 'https://invalid.example/setup.exe' } }); },
  }), /Blocked installer download redirect/);
  assert.equal(calls, 1);
});
test('the downloader follows an approved GitHub asset redirect, streams bytes to disk, and enforces maxBytes', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-tray-dl-'));
  const target = path.join(dir, 'download.bin');
  const oversizeTarget = path.join(dir, 'oversize.bin');
  t.after(() => {
    for (const file of [target, oversizeTarget]) fs.rmSync(file, { force: true });
    fs.rmdirSync(dir);
  });
  const payload = Buffer.from('MZ-synthetic-installer-bytes-1.3.28');
  let step = 0;
  await streamInstallerDownload(new URL(url('1.3.28')), target, {
    fetchImpl: async (reqUrl) => {
      step++;
      if (step === 1) {
        return new Response(null, { status: 302, headers: { Location: 'https://release-assets.githubusercontent.com/github-production-release-asset/test/PoE2-Companion-Setup.exe?token=ok' } });
      }
      assert.equal(reqUrl.origin, 'https://release-assets.githubusercontent.com');
      return new Response(payload, { status: 200, headers: { 'content-length': String(payload.length) } });
    },
  });
  assert.equal(step, 2);
  assert.deepEqual(fs.readFileSync(target), payload);
  await assert.rejects(streamInstallerDownload(new URL(url('1.3.28')), oversizeTarget, {
    maxBytes: 8,
    fetchImpl: async () => new Response(payload, { status: 200 }),
  }), /size is out of expected bounds/);
});
test('readInstallerInfo runs Windows PowerShell cleanly without ENOENT or parser errors', { skip: process.platform !== 'win32' }, () => {
  const helper = path.join(__dirname, '../overlay/win-helper/poe2-win-helper.exe');
  if (!fs.existsSync(helper)) return;
  const info = readInstallerInfo(helper).trim();
  const [status, subject] = info.split('|');
  assert.match(status, /^(?:Valid|NotSigned|HashMismatch|UnknownError)$/);
  if (status === 'Valid') assert.ok(subject.split(/,\s*/).includes('CN=Randall Pitts'));
});

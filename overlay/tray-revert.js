'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { releases } = require('../hub/changelog.json');
const repo = 'mistapitts/poe2-companion-public';
const assetName = 'PoE2-Companion-Setup.exe';
const pages = 'https://github.com/' + repo + '/releases';
const officialRepoApi = 'https://api.github.com/repos/' + repo;
const releasesApi = officialRepoApi + '/releases';
const pageSuffix = page => '?per_page=30' + (page > 1 ? '&page=' + page : '');
const assetOrigins = new Set([
  'https://release-assets.githubusercontent.com',
  'https://objects.githubusercontent.com',
  'https://github-releases.githubusercontent.com',
]);
function stableVersion(value) {
  const version = typeof value === 'string' ? value.trim().replace(/^v/i, '') : '';
  if (!/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(version)) return '';
  return version.split('.').map(Number).every(Number.isSafeInteger) ? version : '';
}
function compare(a, b) {
  const left = a.split('.').map(Number), right = b.split('.').map(Number);
  return left.map((n, i) => n - right[i]).find(Boolean) || 0;
}
function isRejectedRelease(row) {
  return Boolean(row?.draft || row?.prerelease || row?.broken || row?.yanked || row?.withdrawn ||
    /^(?:draft|pre[- ]?release|broken|yanked|withdrawn)$/i.test(String(row?.status || '')) ||
    /^\s*\[(?:broken|yanked|withdrawn)\]/i.test(String(row?.name || '')) ||
    /<!--\s*poe2-companion:\s*(?:broken|yanked|withdrawn)\s*-->/i.test(String(row?.body || '')));
}
const knownBroken = new Set(releases.filter(isRejectedRelease).map(row => stableVersion(row.version)));
function setupUrl(version) {
  return pages + '/download/v' + version + '/' + assetName;
}
function versionInInstallerUrl(url) {
  if (url.origin !== 'https://github.com' || url.username || url.password || url.hash || url.search) return '';
  const version = stableVersion(url.pathname.split('/').at(-2));
  return version && url.href === setupUrl(version) ? version : '';
}
function isOfficialInstallerUrl(url, allowAsset = false) {
  if (url.username || url.password || url.hash) return false;
  if (allowAsset && assetOrigins.has(url.origin)) return true;
  return !!versionInInstallerUrl(url);
}
async function officialJson(fetchImpl, url) {
  const response = await fetchImpl(url, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'poe2-companion' },
    credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('The official GitHub release list is unavailable.');
  return { payload: await response.json(), link: response.headers?.get('link') };
}
function nextReleasePage(link, page) {
  const entry = String(link || '').split(',').find(part => /;\s*rel="next"\s*$/i.test(part));
  if (!entry) return null;
  try {
    const url = new URL(/^\s*<([^>]+)>/.exec(entry)?.[1]);
    const numeric = /^\/repositories\/([1-9]\d*)\/releases$/.exec(url.pathname)?.[1];
    if (url.origin !== 'https://api.github.com' || url.username || url.password || url.hash ||
        (!numeric && url.href.split('?')[0] !== releasesApi) || url.searchParams.size !== 2 ||
        url.searchParams.get('per_page') !== '30' || url.searchParams.get('page') !== String(page + 1)) return null;
    return { numeric };
  } catch { return null; }
}
function isPortableInstall({ env = {}, packaged, execPath, existsSync } = {}) {
  if (env.PORTABLE_EXECUTABLE_FILE) return true;
  return Boolean(packaged && execPath && typeof existsSync === 'function' &&
    !existsSync(path.win32.join(path.win32.dirname(execPath), 'Uninstall PoE2 Companion.exe')));
}
function officialTarget(row, current, direction) {
  const version = stableVersion(row?.tag_name);
  if (!version || isRejectedRelease(row) || knownBroken.has(version)) return null;
  const order = compare(version, current);
  if (direction === 'rollback' ? order >= 0 : order <= 0) return null;
  const installerUrl = setupUrl(version);
  if (!Array.isArray(row.assets) || !row.assets.some(file =>
    file?.name === assetName && file.browser_download_url === installerUrl)) return null;
  return { version, installerUrl, page: pages + '/tag/v' + version };
}
async function resolvePreviousStableRelease({ currentVersion, fetchImpl = fetch } = {}) {
  const current = stableVersion(currentVersion);
  if (!current) return null;
  const rows = [];
  let repositoryId;
  for (let page = 1; page <= 3; page++) {
    let result;
    try { result = await officialJson(fetchImpl, releasesApi + pageSuffix(page)); }
    catch (err) { if (page === 1) throw err; break; }
    if (!Array.isArray(result.payload)) break;
    rows.push(...result.payload);
    const next = page < 3 ? nextReleasePage(result.link, page) : null;
    if (!next) break;
    if (next.numeric && repositoryId === undefined) {
      try {
        const { payload: data } = await officialJson(fetchImpl, officialRepoApi);
        repositoryId = data?.full_name?.toLowerCase() === repo && Number.isSafeInteger(data.id) && data.id > 0 ? String(data.id) : null;
      } catch { repositoryId = null; }
    }
    if (next.numeric && next.numeric !== repositoryId) break;
  }
  return rows.map(row => officialTarget(row, current, 'rollback')).filter(Boolean)
    .sort((a, b) => compare(b.version, a.version))[0] || null;
}
async function resolveUpdate({ requestedVersion, currentVersion, fetchImpl = fetch } = {}) {
  const current = stableVersion(currentVersion), requested = stableVersion(requestedVersion);
  if (!current || !requested || compare(requested, current) <= 0 || knownBroken.has(requested)) return null;
  const { payload: row } = await officialJson(fetchImpl, releasesApi + '/tags/v' + requested);
  return stableVersion(row?.tag_name) === requested ? officialTarget(row, current, 'update') : null;
}
function installerBlockReason(fileInfo, version) {
  const [status, publisher = '', fileVersion = ''] = String(fileInfo || '').trim().split('|');
  if (status !== 'Valid' || !publisher.split(/,\s*/).includes('CN=Randall Pitts')) return 'The installer signature could not be verified. Nothing was installed.';
  const product = fileVersion.trim().match(/^(\d+\.\d+\.\d+)(?:\.0)?$/)?.[1];
  if (!product || product !== version) return 'The installer did not match the requested version. Nothing was installed.';
  return '';
}
function readInstallerInfo(file) {
  const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const psDir = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0');
  const psExe = path.join(psDir, 'powershell.exe');
  const cmd = "$p=$env:POE2_INSTALLER_TO_CHECK; $s=Get-AuthenticodeSignature -LiteralPath $p; $sub=if($s.SignerCertificate){$s.SignerCertificate.Subject}else{''}; $v=(Get-Item -LiteralPath $p).VersionInfo.ProductVersion; Write-Output ($s.Status.ToString() + '|' + $sub + '|' + $v)";
  return execFileSync(psExe, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(cmd, 'utf16le').toString('base64')],
    { windowsHide: true, timeout: 15000, encoding: 'utf8', env: { SystemRoot: systemRoot, WINDIR: systemRoot,
      PATH: [path.join(systemRoot, 'System32'), psDir].join(path.delimiter), POE2_INSTALLER_TO_CHECK: file } });
}

const MAX_INSTALLER_BYTES = 300 * 1024 * 1024;
const INSTALLER_DOWNLOAD_TIMEOUT_MS = 60 * 60 * 1000; // in total: a slow connection may take its time
const INSTALLER_STALL_MS = 60 * 1000; // but data has to keep coming
async function streamInstallerDownload(url, target, { fetchImpl = fetch, maxBytes = MAX_INSTALLER_BYTES,
  timeoutMs = INSTALLER_DOWNLOAD_TIMEOUT_MS, stallMs = INSTALLER_STALL_MS } = {}) {
  const controller = new AbortController();
  let givenUp = null;
  const giveUp = (why) => {
    givenUp = givenUp || new Error(`Download aborted: ${why} Check your internet connection and try again.`);
    controller.abort();
  };
  const timer = setTimeout(() => giveUp('it took too long.'), timeoutMs);
  let stallTimer = null;
  const dataArrived = () => {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => giveUp('no more data arrived.'), stallMs);
  };
  let bytes = 0;
  try {
    let current = new URL(url);
    let response;
    dataArrived();
    for (let redirects = 0; redirects <= 5; redirects++) {
      if (!isOfficialInstallerUrl(current, redirects > 0)) throw new Error('Blocked installer download redirect.');
      response = await fetchImpl(current, { redirect: 'manual', signal: controller.signal });
      dataArrived();
      if (![301, 302, 303, 307, 308].includes(response.status)) break;
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location || redirects === 5) throw new Error('Too many installer download redirects.');
      current = new URL(location, current);
    }
    if (!response?.ok || !response.body) throw new Error(`Installer download failed (HTTP ${response?.status || 'unavailable'}).`);
    const declared = response.headers.get('content-length');
    if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) {
      await response.body.cancel();
      throw new Error('Downloaded installer size is out of expected bounds.');
    }
    const limit = new Transform({ transform(chunk, _encoding, callback) {
      dataArrived();
      bytes += chunk.length;
      if (bytes > maxBytes) callback(new Error('Downloaded installer size is out of expected bounds.'));
      else callback(null, chunk);
    } });
    await pipeline(Readable.fromWeb(response.body), limit, fs.createWriteStream(target, { flags: 'wx' }), { signal: controller.signal });
    if (!bytes) throw new Error('Downloaded installer was empty.');
  } catch (err) {
    throw givenUp || err;
  } finally {
    clearTimeout(timer);
    clearTimeout(stallTimer);
    controller.abort();
  }
}

// Coordinator capabilities are captured here and never accepted as IPC arguments.
function createReleaseInstaller({ currentVersion, canUseSettings, dialog, portable, platform = process.platform,
  fetchImpl = fetch, setStatus = () => {}, makeTemp, openInstaller, openBrowser, readInfo = readInstallerInfo,
  download = streamInstallerDownload, cleanup = dir => fs.rmSync(dir, { recursive: true, force: true }) }) {
  let busy = false;
  function revertFromTray() { return perform('rollback', null, true); }
  function revertFromSettings() { return perform('rollback', null, false); }
  function updateFromSettings(version) { return perform('update', version, false); }
  async function perform(direction, requestedVersion, fromTray) {
    if (!fromTray && !canUseSettings()) return { ok: false, error: 'Accept the welcome agreement before using this option.' };
    if (busy) return { ok: false, error: 'Another version is already being checked or downloaded.' };
    if (platform !== 'win32') return { ok: false, error: 'The installer requires Windows.' };
    busy = true;
    let dir, opened = false;
    const reverting = direction === 'rollback';
    const title = reverting ? 'Could Not Revert Version' : 'Could Not Update Version';
    try {
      const current = stableVersion(currentVersion());
      const target = reverting ? await resolvePreviousStableRelease({ currentVersion: current, fetchImpl })
        : await resolveUpdate({ currentVersion: current, requestedVersion, fetchImpl });
      if (!target) throw new Error(reverting ? 'No earlier stable official release could be found.' : 'No newer stable official release could be found.');
      const url = new URL(target.installerUrl);
      const version = versionInInstallerUrl(url);
      if (!version || version !== target.version || knownBroken.has(version) ||
          (reverting ? compare(version, current) >= 0 : compare(version, current) <= 0)) {
        throw new Error('This version cannot be installed.');
      }
      if (reverting) {
        const prompt = await dialog.showMessageBox({ type: 'question', title: 'Revert to Previous Version',
          message: `Revert PoE2 Companion from v${current} to v${version}?`,
          detail: 'Your settings, HUD layout and saved builds will be kept. PoE2 Companion will close before opening the installer.',
          buttons: [`Revert to v${version}`, 'Cancel'], defaultId: 1, cancelId: 1, noLink: true });
        if (prompt.response !== 0) return { ok: false, cancelled: true };
      }
      if (portable()) {
        await openBrowser(target.page);
        const message = 'The portable app cannot replace itself. Download the portable file from the official release page. Your settings are kept.';
        if (fromTray) await dialog.showMessageBox({ type: 'info', title: 'Portable Copy', message, buttons: ['OK'] });
        return { ok: false, code: 'PORTABLE_COPY', error: message };
      }
      setStatus(`PoE2 Companion: downloading v${version}…`);
      dir = makeTemp();
      const file = path.join(dir, assetName);
      await download(url, file, { fetchImpl });
      const problem = installerBlockReason(readInfo(file), version);
      if (problem) throw new Error(problem);
      const result = await openInstaller(file);
      if (!result?.ok) throw new Error(result?.error || 'The installer could not be opened. Nothing was installed.');
      opened = true;
      return { ok: true };
    } catch (error) {
      const detail = error?.message || 'Nothing was installed. Please try again.';
      if (fromTray) dialog.showErrorBox(title, detail);
      return { ok: false, error: detail };
    } finally {
      if (dir && !opened) { try { cleanup(dir); } catch { /* left in this attempt’s temporary folder */ } }
      busy = false;
      setStatus('');
    }
  }
  return { revertFromTray, revertFromSettings, updateFromSettings };
}
module.exports = { isPortableInstall, resolvePreviousStableRelease, resolveUpdate, isOfficialInstallerUrl, installerBlockReason,
  readInstallerInfo, streamInstallerDownload, createReleaseInstaller };

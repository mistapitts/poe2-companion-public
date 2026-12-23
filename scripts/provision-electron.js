'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;

/** The processor a Windows program was built for, or 0 for anything else. */
function processorOf(file) {
  try {
    const head = Buffer.alloc(4096);
    const fd = fs.openSync(file, 'r');
    try { fs.readSync(fd, head, 0, head.length, 0); } finally { fs.closeSync(fd); }
    const pe = head.readUInt32LE(0x3c);
    return head.toString('latin1', pe, pe + 4) === 'PE\0\0' ? head.readUInt16LE(pe + 4) : 0;
  } catch {
    return 0;
  }
}

/**
 * The release is always x64, also when an ARM64 PC builds it, and is checked file by file against this runtime.
 * Returns the environment that makes Electron's installer fetch exactly that one, with its own checksums.
 */
function prepareReleaseRuntime(electronDir) {
  const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
  const { version } = readJson(path.join(electronDir, 'package.json'));
  const locked = readJson(path.join(electronDir, '..', '..', 'package-lock.json')).packages['node_modules/electron'].version;
  if (version !== locked) {
    throw new Error(`[provision-electron] Electron ${version} is installed, but package-lock.json names ${locked}. Run "npm ci" first.`);
  }
  // The installer keeps any runtime of the right version, also one for another processor.
  const dist = path.join(electronDir, 'dist');
  const processor = processorOf(path.join(dist, 'electron.exe'));
  if (processor && processor !== 0x8664) fs.rmSync(dist, { recursive: true, force: true });

  const env = { ...process.env, ELECTRON_INSTALL_PLATFORM: 'win32', ELECTRON_INSTALL_ARCH: 'x64' };
  delete env.ELECTRON_OVERRIDE_DIST_PATH;
  delete env.electron_use_remote_checksums;
  delete env.npm_config_electron_use_remote_checksums;
  return env;
}

// Electron downloads its runtime the first time something requires it. Test files run in parallel
// processes, so without this step several of them would unpack into the same folder at once.
// Electron's own installer does the work: it checks the installed version and checksums, and
// returns straight away when the runtime is already there.
function provisionElectron({
  electronDir = path.resolve(__dirname, '..', 'node_modules', 'electron'),
  timeoutMs = DOWNLOAD_TIMEOUT_MS,
  stdio = 'inherit',
  release = false,
} = {}) {
  const installer = path.join(electronDir, 'install.js');
  if (!fs.existsSync(installer)) {
    throw new Error('[provision-electron] Electron is not installed. Run "npm ci" first.');
  }
  const env = release ? prepareReleaseRuntime(electronDir) : process.env;
  const res = spawnSync(process.execPath, [installer], { stdio, timeout: timeoutMs, windowsHide: true, env });
  if (res.error && res.error.code === 'ETIMEDOUT') {
    throw new Error(`[provision-electron] The Electron runtime download did not finish within ${Math.round(timeoutMs / 1000)} seconds. Check your internet connection and try again.`);
  }
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error('[provision-electron] Could not download the Electron runtime (see the error above). An internet connection is needed the first time only.');
  }
  const pathFile = path.join(electronDir, 'path.txt');
  const executable = fs.existsSync(pathFile) && path.join(electronDir, 'dist', fs.readFileSync(pathFile, 'utf8'));
  if (!executable || !fs.existsSync(executable)) {
    throw new Error('[provision-electron] The Electron installer finished but its runtime is missing. Delete node_modules/electron and run "npm ci" again.');
  }
  return executable;
}

if (require.main === module) {
  try {
    provisionElectron({ release: process.argv.includes('--release') });
  } catch (err) {
    console.error(err.message || err);
    process.exit(1);
  }
}

module.exports = { provisionElectron };

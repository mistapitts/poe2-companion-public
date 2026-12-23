'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;

// Electron downloads its runtime the first time something requires it. Test files run in parallel
// processes, so without this step several of them would unpack into the same folder at once.
// Electron's own installer does the work: it checks the installed version and checksums, and
// returns straight away when the runtime is already there.
function provisionElectron({
  electronDir = path.resolve(__dirname, '..', 'node_modules', 'electron'),
  timeoutMs = DOWNLOAD_TIMEOUT_MS,
  stdio = 'inherit',
} = {}) {
  const installer = path.join(electronDir, 'install.js');
  if (!fs.existsSync(installer)) {
    throw new Error('[provision-electron] Electron is not installed. Run "npm ci" first.');
  }
  const res = spawnSync(process.execPath, [installer], { stdio, timeout: timeoutMs, windowsHide: true });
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
    provisionElectron();
  } catch (err) {
    console.error(err.message || err);
    process.exit(1);
  }
}

module.exports = { provisionElectron };

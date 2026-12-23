const fs = require('fs');
const path = require('path');

// The config comes last: once it is there, the player's data has arrived.
const APP_DATA = ['Local State', 'Local Storage', 'builds', 'data', 'diagnostic-events.json', 'overlay-config.json'];

// Electron's own folder is shared by every app that is started as a bare script.
function isPublicEditionFolder(dir) {
  try {
    const config = JSON.parse(fs.readFileSync(path.join(dir, 'overlay-config.json'), 'utf8').replace(/^\uFEFF/, ''));
    return config.legalAcceptance?.edition === 'public';
  } catch {
    return false;
  }
}

/**
 * Up to v1.3.26 "npm start" ran a bare script, so Electron kept the app's data in its own "Electron" folder.
 * Copies that data into the app's real folder unless the app already has data there; the old folder is left as it is.
 * Must run before Electron is ready: "Local State" holds the key of the saved API keys and is read only once.
 */
function adoptOldSourceData(app) {
  const target = app.getPath('userData');
  const old = path.join(app.getPath('appData'), 'Electron');
  const isUsed = ['builds', 'data', 'overlay-config.json'].some((name) => fs.existsSync(path.join(target, name)));
  if (app.isPackaged || isUsed || !isPublicEditionFolder(old)) return;
  const copy = path.join(target, 'old-source-data.tmp');
  const moved = [];
  try {
    fs.rmSync(copy, { recursive: true, force: true });
    const names = APP_DATA.filter((name) => fs.existsSync(path.join(old, name)));
    for (const name of names) fs.cpSync(path.join(old, name), path.join(copy, name), { recursive: true });
    for (const name of names) {
      fs.rmSync(path.join(target, name), { recursive: true, force: true });
      moved.push(name);
      fs.renameSync(path.join(copy, name), path.join(target, name));
    }
    fs.rmSync(copy, { recursive: true, force: true });
  } catch (err) {
    console.warn(`Could not copy the data of earlier source runs, using it where it is: ${err.message}`);
    for (const name of [...moved, path.basename(copy)]) {
      try { fs.rmSync(path.join(target, name), { recursive: true, force: true }); } catch { /* the next start tries again */ }
    }
    app.setPath('userData', old);
  }
}

module.exports = { adoptOldSourceData };

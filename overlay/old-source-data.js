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
 * The complete copy waits in its own folder until every part is in place, so a start that was cut short in between
 * is finished by the next one.
 */
function adoptOldSourceData(app) {
  const target = app.getPath('userData');
  const old = path.join(app.getPath('appData'), 'Electron');
  const copy = path.join(target, 'old-source-data.tmp');
  const ready = path.join(target, 'old-source-data.ready');
  const has = (dir, name) => fs.existsSync(path.join(dir, name));
  const remove = (file) => fs.rmSync(file, { recursive: true, force: true });
  const names = APP_DATA.filter((name) => has(old, name));
  const wasCutShort = names.some((name) => has(ready, name));
  const isUsed = !wasCutShort && ['builds', 'data', 'overlay-config.json'].some((name) => has(target, name));
  if (app.isPackaged || !isPublicEditionFolder(old)) return;
  if (isUsed) {
    // The last start may have been cut short right before it removed this folder, which is empty then.
    try { fs.rmdirSync(ready); } catch { /* not there */ }
    return;
  }
  let isMoving = false;
  try {
    if (!wasCutShort || !names.every((name) => has(ready, name) || has(target, name))) {
      remove(copy);
      remove(ready);
      for (const name of names) fs.cpSync(path.join(old, name), path.join(copy, name), { recursive: true });
      fs.renameSync(copy, ready);
    }
    isMoving = true;
    for (const name of names.filter((n) => has(ready, n))) {
      remove(path.join(target, name));
      fs.renameSync(path.join(ready, name), path.join(target, name));
    }
  } catch (err) {
    console.warn(`Could not copy the data of earlier source runs, using it where it is: ${err.message}`);
    const moved = isMoving ? names.filter((name) => !has(ready, name)) : [];
    for (const name of [...moved, path.basename(copy), path.basename(ready)]) {
      try { remove(path.join(target, name)); } catch { /* the next start tries again */ }
    }
    app.setPath('userData', old);
    return;
  }
  try { remove(ready); } catch { /* it is empty now */ }
}

module.exports = { adoptOldSourceData };

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { provisionElectron } = require('./provision-electron');

const root = path.resolve(__dirname, '..');

function readText(filePath) {
  return fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
}

function readJson(filePath) {
  return JSON.parse(readText(filePath));
}

function licenseFiles(packageDir) {
  const entries = fs.readdirSync(packageDir, { withFileTypes: true });
  const files = entries
    .filter(entry => entry.isFile() &&
      /^(LICENSE|LICENCE|COPYING|NOTICE|COPYRIGHT|AUTHORS)([._ -]|$)/i.test(entry.name))
    .map(entry => entry.name)
    .sort();

  const hasLicense = files.some(name => /^(LICENSE|LICENCE|COPYING)([._ -]|$)/i.test(name));
  const notices = files.map(name => ({ name, text: readText(path.join(packageDir, name)) }));

  // Some packages (such as cookie-signature) ship their complete license
  // under a README heading instead of in a standalone license file.
  if (!hasLicense) {
    const readme = entries.find(entry => entry.isFile() && /^readme(?:\..+)?$/i.test(entry.name));
    if (readme) {
      const contents = readText(path.join(packageDir, readme.name));
      // Read the entire tail from that heading rather than dropping license
      // paragraphs in a package whose readme uses additional subheadings.
      const start = contents.search(/^#{1,6}\s+licen[cs]e[^\n]*$/mi);
      if (start !== -1 && /copyright/i.test(contents.slice(start))) {
        notices.push({ name: `${readme.name} (License section)`, text: contents.slice(start).trim() });
      }
    }
  }

  if (!notices.length || !notices.some(notice => /licen[cs]e|copying/i.test(notice.name) && notice.text)) {
    throw new Error(`Missing license text in ${path.relative(root, packageDir)}. Review the package notices before distribution.`);
  }
  return notices;
}

function installedProductionPackages() {
  const lock = readJson(path.join(root, 'package-lock.json'));
  if (!lock.packages) throw new Error('Expected a package-lock.json with installed package paths.');

  const production = [];
  for (const [relativeDir, entry] of Object.entries(lock.packages)) {
    if (!relativeDir || entry.dev === true) continue;
    const packageDir = path.resolve(root, relativeDir);
    const installedManifest = path.join(packageDir, 'package.json');
    if (!fs.existsSync(installedManifest)) {
      if (entry.optional === true) continue;
      throw new Error(`Required production package is missing: ${relativeDir}. Run npm ci before generating notices.`);
    }
    const pkg = readJson(installedManifest);
    if (entry.version !== pkg.version) {
      throw new Error(`Installed package differs from package-lock.json: ${relativeDir}. Run npm ci.`);
    }
    production.push({ relativeDir, packageDir, pkg });
  }

  production.sort((a, b) => a.relativeDir.localeCompare(b.relativeDir));
  return production;
}

function generateNotices() {
  const app = readJson(path.join(root, 'package.json'));
  const packages = installedProductionPackages();
  const electronDir = path.join(root, 'node_modules', 'electron');
  const electron = readJson(path.join(electronDir, 'package.json'));
  const chromiumNotices = path.join(electronDir, 'dist', 'LICENSES.chromium.html');
  provisionElectron();
  if (!fs.existsSync(chromiumNotices)) {
    throw new Error('Electron runtime Chromium notices are missing. Run npm ci before packaging.');
  }

  const lines = [
    `PoE2 Companion Public Edition ${app.version} — Third-Party License Notices`,
    'Generated from installed production npm packages and the installed Electron runtime.',
    'Individual components remain subject to their own license terms.',
    '',
    '===== PoE2 Companion (MIT License) =====',
    readText(path.join(root, 'LICENSE')),
    '',
    '===== Path of Building Community (PoE2) (independent integration & in-memory patches, MIT License) =====',
    'Copyright (c) 2016 David Gowor',
    'The application uses the user\'s separately installed Path of Building Community (PoE2). Its program and game data are not distributed with PoE2 Companion.',
    'Upstream MIT and component license notices: https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/blob/dev/LICENSE.md',
    '',
    'This release also includes overlay/pob-headless/coach_pob2_fixes.lua (applied strictly in memory without modifying the user\'s installed Path of Building 2 folder), which contains small derivative portions of Path of Building Community under the MIT License (full copy also shipped at overlay/pob-headless/LICENSE_PathOfBuilding.txt):',
    '',
    readText(path.join(root, 'overlay', 'pob-headless', 'LICENSE_PathOfBuilding.txt')),
    '',
    '===== RePoE PoE 2 Export (repoe-fork/poe2, MIT License) =====',
    'Derived modifier tier, roll range, item-level gate, and anoint recipe tables in hub/pricer-data/pricer-mod-table.json and hub/pricer-data/anoint-recipes.json are compiled from the MIT-licensed RePoE PoE 2 export (https://github.com/repoe-fork/poe2; full provenance in hub/pricer-data/pricer-mod-table.provenance.json, license text at hub/pricer-data/LICENSE_RePoE.txt):',
    '',
    readText(path.join(root, 'hub', 'pricer-data', 'LICENSE_RePoE.txt')),
    '',
    'The bundled Craft Helper data in hub/craft-data/craft-pack.json records its exact source and compiler outputs in hub/craft-data/craft-pack.provenance.json. The source notice is shipped at hub/craft-data/LICENSE_RePoE.txt:',
    '',
    readText(path.join(root, 'hub', 'craft-data', 'LICENSE_RePoE.txt')),
    '',
    '===== Sidekick PoE 2 Trade Stats (Sidekick-Poe/Sidekick, MIT License) =====',
    'Trade stat ID mappings and anoint recipe references in hub/pricer-data/pricer-mod-table.json and hub/pricer-data/anoint-recipes.json use the MIT-licensed Sidekick PoE 2 stat lists (https://github.com/Sidekick-Poe/Sidekick; full provenance in hub/pricer-data/pricer-mod-table.provenance.json, license text at hub/pricer-data/LICENSE_Sidekick.txt):',
    '',
    readText(path.join(root, 'hub', 'pricer-data', 'LICENSE_Sidekick.txt')),
    '',
    `===== Electron ${electron.version} (MIT License) =====`,
    readText(path.join(electronDir, 'dist', 'LICENSE')),
    '',
    'Chromium and other native runtime component license notices are distributed in full in LICENSES.chromium.html in the Electron application directory.',
    'Electron license and copyright notices are also distributed as LICENSE.electron.txt.',
    '',
    `===== Installed production packages (${packages.length}) =====`,
  ];

  for (const { relativeDir, packageDir, pkg } of packages) {
    lines.push('', `===== ${pkg.name} ${pkg.version} =====`, `Package path: ${relativeDir}`, `Declared license: ${typeof pkg.license === 'string' ? pkg.license : JSON.stringify(pkg.license || 'See notice')}`);
    for (const notice of licenseFiles(packageDir)) {
      lines.push('', `--- ${notice.name} ---`, notice.text);
    }
  }

  const outputPath = path.join(root, 'THIRD_PARTY_NOTICES.txt');
  fs.writeFileSync(outputPath, lines.join('\n') + '\n', 'utf8');
  console.log(`Generated ${path.basename(outputPath)} for ${packages.length} installed production packages and Electron ${electron.version}.`);
}

if (require.main === module) generateNotices();

module.exports = { generateNotices };

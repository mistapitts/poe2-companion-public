'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('./helpers/isolated-env');

const { fBuildRelease, fNoSevenZip, fPackAsar, fVerify, fWrite } = require('./helpers/release-fixture');

const F_BROKEN_BUILDS = [
  ['a tampered app.asar', /packaged hub\/server\.js does not match the source tree/, (r) => fPackAsar(r, { edit: (s) => fWrite(s, 'hub/server.js', '// changed') })],
  ['an extra file in app.asar', /unexpected file: hub\/debug\.js/, (r) => fPackAsar(r, { edit: (s) => fWrite(s, 'hub/debug.js', '') })],
  ['a missing source file in app.asar', /missing overlay\/main\.js/, (r) => fPackAsar(r, { edit: (s) => fs.rmSync(path.join(s, 'overlay/main.js')) })],
  ['a changed dependency', /node_modules\/express\/index\.js does not match/, (r) => fPackAsar(r, { edit: (s) => fWrite(s, 'node_modules/express/index.js', '// other') })],
  ['a missing dependency', /missing the dependency bytes@3\.1\.2/, (r) => fPackAsar(r, { edit: (s) => fs.rmSync(path.join(s, 'node_modules/express/node_modules'), { recursive: true }) })],
  ['the wrong packaged version', /is version 1\.3\.26, expected/, (r) => fPackAsar(r, { edit: (s) => {
    const file = path.join(s, 'package.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), version: '1.3.26' }));
  } })],
  ['a changed package entry point', /packaged package\.json does not match/, (r) => fPackAsar(r, { edit: (s) => {
    const file = path.join(s, 'package.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), main: 'other.js' }));
  } })],
  ['the helper locked inside app.asar', /must be stored outside app\.asar/, (r) => fPackAsar(r, { unpackDir: 'overlay/pob-headless' })],
  ['a missing helper', /Missing unpacked app file/, (r) => fs.rmSync(path.join(r.unpacked, 'resources/app.asar.unpacked/overlay/win-helper/poe2-win-helper.exe'))],
  ['a changed Lua worker', /pob_worker\.lua does not match/, (r) => fWrite(r.unpacked, 'resources/app.asar.unpacked/overlay/pob-headless/pob_worker.lua', '-- old')],
  ['a different Electron runtime', /ffmpeg\.dll does not match the installed Electron runtime/, (r) => fWrite(r.unpacked, 'ffmpeg.dll', 'ffmpeg 43')],
];

for (const [what, expected, breakBuild] of F_BROKEN_BUILDS) {
  test(`RC14 release verification rejects ${what}`, { skip: fNoSevenZip }, async (t) => {
    const release = await fBuildRelease(t);
    await breakBuild(release);
    await assert.rejects(fVerify(release, { finalize: true }), expected);
    assert.equal(fs.existsSync(path.join(release.dist, 'SHA256SUMS.txt')), false, 'A rejected build gets no manifest');
  });
}

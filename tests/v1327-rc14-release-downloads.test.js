'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('./helpers/isolated-env');

const { fBuildRelease, fNoSevenZip, fPackInstaller, fPackZip, fPkg, fVerify, fWrite } = require('./helpers/release-fixture');

const F_BROKEN_BUILDS = [
  ['an extra program in win-unpacked', /Unexpected file in win-unpacked: tool\.exe/, (r) => fWrite(r.unpacked, 'tool.exe', 'x')],
  ['a .zip missing an app resource', /\.zip is missing resources\/app\.asar\./, (r) => {
    const dir = path.join(r.root, 'zip-src');
    fs.cpSync(r.unpacked, dir, { recursive: true });
    fs.rmSync(path.join(dir, 'resources/app.asar'));
    fs.rmSync(path.join(dir, 'resources/elevate.exe'));
    fPackZip(r, dir);
  }],
  ['a .zip with an extra program', /\.zip contains an unexpected file: bonus\.exe/, (r) => {
    const dir = path.join(r.root, 'zip-src');
    fs.cpSync(r.unpacked, dir, { recursive: true });
    fs.rmSync(path.join(dir, 'resources/elevate.exe'));
    fWrite(dir, 'bonus.exe', 'x');
    fPackZip(r, dir);
  }],
  ['an installer that still holds an earlier build', /resources\/app\.asar in .*Setup.* does not match win-unpacked/, async (r) => {
    const dir = path.join(r.root, 'old-app');
    fs.cpSync(r.unpacked, dir, { recursive: true });
    fWrite(dir, 'resources/app.asar', 'an earlier build of the same version');
    fPackInstaller(r, r.names.setup, dir);
  }],
  ['a portable app without the app inside', /does not contain the app package/, (r) => fWrite(r.dist, r.names.portable, 'just a stub')],
  ['a missing portable app', /Missing portable download/, (r) => fs.rmSync(path.join(r.dist, r.names.portable))],
  ['a missing .zip', /Missing zip download/, (r) => fs.rmSync(path.join(r.dist, r.names.zip))],
  ['an unexpected program in dist', /Unexpected file in dist: Companion-Helper\.exe/, (r) => fWrite(r.dist, 'Companion-Helper.exe', 'x')],
  ['an unknown unversioned download', /Unexpected file in dist: PoE2-Companion-win-x64\.zip/, (r) => fWrite(r.dist, 'PoE2-Companion-win-x64.zip', 'x')],
];

for (const [what, expected, breakBuild] of F_BROKEN_BUILDS) {
  test(`RC14 release verification rejects ${what}`, { skip: fNoSevenZip }, async (t) => {
    const release = await fBuildRelease(t);
    await breakBuild(release);
    await assert.rejects(fVerify(release, { finalize: true }), expected);
    assert.equal(fs.existsSync(path.join(release.dist, 'SHA256SUMS.txt')), false, 'A rejected build gets no manifest');
  });
}

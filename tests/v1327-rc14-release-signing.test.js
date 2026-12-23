'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('./helpers/isolated-env');

const { DOWNLOAD_ALIASES, hashWithoutSignature } = require('../scripts/verify-dist-signatures');
const { fBuildRelease, fNoSevenZip, fVerify } = require('./helpers/release-fixture');

test('RC14 release verification accepts a complete build and writes a manifest it then checks', { skip: fNoSevenZip }, async (t) => {
  const release = await fBuildRelease(t);
  await assert.rejects(fVerify(release), /Missing download/, 'A build that was never finalized is not a release');

  const signed = [];
  const files = await fVerify(release, { finalize: true, checkSignature: (file) => { signed.push(path.relative(release.root, file).replace(/\\/g, '/')); return 'STATUS=Valid SUBJECT=CN=X'; } });
  assert.deepEqual(files, Object.keys(DOWNLOAD_ALIASES));
  assert.deepEqual(signed.sort(), [
    `dist/${release.names.portable}`, `dist/${release.names.setup}`, `dist/win-unpacked/${release.app}`,
    'dist/win-unpacked/resources/app.asar.unpacked/overlay/win-helper/poe2-win-helper.exe', 'dist/win-unpacked/resources/elevate.exe',
    'overlay/win-helper/poe2-win-helper.exe',
  ].sort());
  for (const [alias, kind] of Object.entries(DOWNLOAD_ALIASES)) {
    assert.ok(fs.readFileSync(path.join(release.dist, alias)).equals(fs.readFileSync(path.join(release.dist, release.names[kind]))));
  }
  const listed = fs.readFileSync(path.join(release.dist, 'SHA256SUMS.txt'), 'utf8').trim().split('\n').map((line) => line.slice(66));
  assert.deepEqual(listed, files, 'Exactly the files to upload');
  for (const name of listed) assert.match(name, /^[\w.-]+$/, 'GitHub renames files with spaces, and then the checksum list would not fit');
  await fVerify(release);
});

test('RC14 release verification rejects unsigned files and mixed publishers', { skip: fNoSevenZip }, async (t) => {
  const release = await fBuildRelease(t);
  for (const unsigned of [release.names.setup, release.names.portable, release.app, 'poe2-win-helper.exe', 'elevate.exe']) {
    const checkSignature = (file) => {
      if (path.basename(file) === unsigned) throw new Error(`unsigned ${unsigned}`);
      return 'STATUS=Valid SUBJECT=CN=X';
    };
    await assert.rejects(fVerify(release, { finalize: true, checkSignature }), new RegExp(`unsigned ${unsigned}`));
  }
  const checkSignature = (file) => `STATUS=Valid SUBJECT=CN=${/elevate/.test(file) ? 'Someone Else' : 'X'}`;
  await assert.rejects(fVerify(release, { finalize: true, checkSignature }), /signed by different publishers/);
});

test('RC14 release verification catches downloads that change after the build', { skip: fNoSevenZip }, async (t) => {
  const release = await fBuildRelease(t);
  await fVerify(release, { finalize: true });
  const manifest = path.join(release.dist, 'SHA256SUMS.txt');
  const alias = path.join(release.dist, 'PoE2-Companion-Setup.exe');
  const good = fs.readFileSync(alias);

  fs.appendFileSync(alias, 'x');
  await assert.rejects(fVerify(release), /PoE2-Companion-Setup\.exe is not a copy of/);
  fs.writeFileSync(alias, good);
  await fVerify(release);

  const lines = fs.readFileSync(manifest, 'utf8');
  fs.writeFileSync(manifest, lines.replace(/^[0-9a-f]{4}/, '0000'));
  await assert.rejects(fVerify(release), /does not match SHA256SUMS\.txt/);
  fs.writeFileSync(manifest, lines.split('\n').slice(1).join('\n'));
  await assert.rejects(fVerify(release), /does not list/);
  fs.writeFileSync(manifest, `${lines}${'0'.repeat(64)}  other.exe\n`);
  await assert.rejects(fVerify(release), /not part of this release: other\.exe/);
});

test('RC14 the helper comparison ignores a second signature but no other change', () => {
  // A minimal 64-bit PE layout: header at 0x80, checksum, certificate pointer, code, certificate.
  const image = ({ code = 0x11, checksum = 0, certificate = null } = {}) => {
    const pe = Buffer.alloc(0x200, code);
    pe.fill(0, 0, 0x180);
    pe.write('MZ', 0, 'latin1');
    pe.writeUInt32LE(0x80, 0x3c);
    pe.write('PE\0\0', 0x80, 'latin1');
    pe.writeUInt16LE(0x20b, 0x98);
    pe.writeUInt32LE(checksum, 0x98 + 64);
    if (!certificate) return pe;
    pe.writeUInt32LE(pe.length, 0x98 + 112 + 32);
    pe.writeUInt32LE(certificate.length, 0x98 + 112 + 36);
    return Buffer.concat([pe, Buffer.from(certificate)]);
  };
  const first = hashWithoutSignature(image({ checksum: 1, certificate: 'signed at 10:00' }));
  assert.equal(hashWithoutSignature(image({ checksum: 2, certificate: 'signed again at 10:05' })), first);
  assert.equal(hashWithoutSignature(image()), first);
  assert.notEqual(hashWithoutSignature(image({ code: 0x12, checksum: 1, certificate: 'signed at 10:00' })), first);
});

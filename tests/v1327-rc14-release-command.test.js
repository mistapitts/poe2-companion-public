'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
require('./helpers/isolated-env');

const { F_MODULES, F_ROOT, F_SEVEN_ZIP, fBuildRelease, fNoSevenZip, fPackAsar, fWrite } = require('./helpers/release-fixture');

test('RC14 the verification command exits non-zero on a bad build and checks unsigned development builds too', { skip: fNoSevenZip }, async (t) => {
  const release = await fBuildRelease(t);
  fs.mkdirSync(path.join(release.root, 'scripts'));
  const script = path.join(release.root, 'scripts', 'verify-dist-signatures.js');
  fs.copyFileSync(path.join(F_ROOT, 'scripts', 'verify-dist-signatures.js'), script);
  const run = (env) => spawnSync(process.execPath, [script, '--finalize'], {
    encoding: 'utf8',
    env: { ...process.env, NODE_PATH: F_MODULES, ELECTRON_BUILDER_7ZIP_PATH: F_SEVEN_ZIP, ALLOW_UNSIGNED_DEV: '', REQUIRE_CODE_SIGN: '', ...env },
  });

  const unsignedRelease = run({});
  assert.equal(unsignedRelease.status, 1);
  assert.match(unsignedRelease.stderr, /Invalid or missing Authenticode signature/);
  assert.equal(run({ ALLOW_UNSIGNED_DEV: '1', REQUIRE_CODE_SIGN: '1' }).status, 1);

  const devBuild = run({ ALLOW_UNSIGNED_DEV: '1' });
  assert.equal(devBuild.status, 0, devBuild.stderr);
  assert.match(devBuild.stdout, /Do not publish it/);
  assert.equal(fs.existsSync(path.join(release.dist, 'SHA256SUMS.txt')), false);

  await fPackAsar(release, { edit: (s) => fWrite(s, 'hub/server.js', '// changed') });
  const tampered = run({ ALLOW_UNSIGNED_DEV: '1' });
  assert.equal(tampered.status, 1);
  assert.match(tampered.stderr, /hub\/server\.js does not match/);
});

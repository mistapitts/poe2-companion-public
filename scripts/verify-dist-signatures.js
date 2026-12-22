const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function verifyBinarySignature(filePath, execSyncFn = spawnSync) {
  const absPath = path.resolve(filePath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`[verify-dist-signatures] Missing expected release binary: ${absPath}`);
  }
  const res = execSyncFn(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$sig = Get-AuthenticodeSignature -LiteralPath $args[0]; Write-Output ("STATUS=" + $sig.Status + " SUBJECT=" + ($sig.SignerCertificate.Subject)); if ($sig.Status -ne 'Valid') { exit 1 }`,
      absPath,
    ],
    { encoding: 'utf8' }
  );
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(
      `[verify-dist-signatures] Invalid or missing Authenticode signature on ${absPath}:\n${(res.stdout || '').trim()} ${(res.stderr || '').trim()}`
    );
  }
  return (res.stdout || '').trim();
}

function collectReleaseBinaries(rootDir = path.resolve(__dirname, '..')) {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const ver = String(pkg.version || '').trim();
  const distDir = path.join(rootDir, 'dist');
  const distEntries = fs.existsSync(distDir) ? fs.readdirSync(distDir) : [];

  const setupExes = distEntries.filter((f) => /Setup.*\.exe$/i.test(f) && (!ver || f.includes(ver)));
  const portableExes = distEntries.filter(
    (f) => /\.exe$/i.test(f) && !/Setup/i.test(f) && !/Uninstall/i.test(f) && (!ver || f.includes(ver))
  );

  if (!setupExes.length) {
    throw new Error(`[verify-dist-signatures] Missing NSIS Setup installer .exe for v${ver} in ${distDir}`);
  }
  if (!portableExes.length) {
    throw new Error(`[verify-dist-signatures] Missing Portable .exe for v${ver} in ${distDir}`);
  }

  const targets = [
    ...setupExes.map((f) => path.join(distDir, f)),
    ...portableExes.map((f) => path.join(distDir, f)),
    path.join(distDir, 'win-unpacked', 'PoE2 Companion.exe'),
    path.join(distDir, 'win-unpacked', 'resources', 'app.asar.unpacked', 'overlay', 'win-helper', 'poe2-win-helper.exe'),
    path.join(rootDir, 'overlay', 'win-helper', 'poe2-win-helper.exe'),
  ];

  // Verify zip artifact exists as well
  const zipFiles = distEntries.filter((f) => /\.zip$/i.test(f) && (!ver || f.includes(ver)));
  if (!zipFiles.length) {
    throw new Error(`[verify-dist-signatures] Missing portable .zip archive for v${ver} in ${distDir}`);
  }

  return [...new Set(targets)];
}

function verifyDistSignatures({ rootDir = path.resolve(__dirname, '..'), execSyncFn = spawnSync } = {}) {
  if (process.platform !== 'win32') {
    console.log('[verify-dist-signatures] Skipping on non-Windows platform.');
    return [];
  }
  if (process.env.ALLOW_UNSIGNED_DEV === '1' && process.env.REQUIRE_CODE_SIGN !== '1') {
    console.log('[verify-dist-signatures] ALLOW_UNSIGNED_DEV=1 set — skipping Authenticode verification.');
    return [];
  }
  const targets = collectReleaseBinaries(rootDir);
  const results = [];
  for (const target of targets) {
    const out = verifyBinarySignature(target, execSyncFn);
    console.log(`[verify-dist-signatures] OK: ${path.relative(rootDir, target)} (${out})`);
    results.push({ file: target, output: out });
  }
  return results;
}

if (require.main === module) {
  try {
    verifyDistSignatures();
  } catch (err) {
    console.error(err.message || err);
    process.exit(1);
  }
}

module.exports = {
  collectReleaseBinaries,
  verifyBinarySignature,
  verifyDistSignatures,
};

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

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
      '$sig = Get-AuthenticodeSignature -LiteralPath $env:POE2_VERIFY_BIN; $subj = if ($sig.SignerCertificate) { $sig.SignerCertificate.Subject } else { "" }; Write-Output ("STATUS=" + $sig.Status + " SUBJECT=" + $subj); if ($sig.Status -ne "Valid") { exit 1 }',
    ],
    {
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, POE2_VERIFY_BIN: absPath },
    }
  );
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(
      `[verify-dist-signatures] Invalid or missing Authenticode signature on ${absPath}:\n${(res.stdout || '').trim()} ${(res.stderr || '').trim()}`
    );
  }
  return (res.stdout || '').trim();
}

function listFilesRecursive(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFilesRecursive(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function verifyPortableZipSignatures(zipPath, winUnpackedDir, execSyncFn = spawnSync) {
  const absZip = path.resolve(zipPath);
  if (!fs.existsSync(absZip)) {
    throw new Error(`[verify-dist-signatures] Missing portable .zip archive: ${absZip}`);
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-verify-zip-'));
  try {
    const expRes = execSyncFn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Expand-Archive -LiteralPath $env:POE2_VERIFY_ZIP -DestinationPath $env:POE2_VERIFY_DEST -Force',
      ],
      {
        encoding: 'utf8',
        windowsHide: true,
        env: { ...process.env, POE2_VERIFY_ZIP: absZip, POE2_VERIFY_DEST: tmpDir },
      }
    );
    if (expRes.error) throw expRes.error;
    if (expRes.status !== 0) {
      throw new Error(
        `[verify-dist-signatures] Failed to inspect portable .zip archive ${absZip}:\n${(expRes.stdout || '').trim()} ${(expRes.stderr || '').trim()}`
      );
    }
    const zipFiles = listFilesRecursive(tmpDir);
    const exeFiles = zipFiles.filter((f) => /\.exe$/i.test(f));
    const appExe = exeFiles.find((f) => path.basename(f).toLowerCase() === 'poe2 companion.exe');
    const helperExe = exeFiles.find((f) => path.basename(f).toLowerCase() === 'poe2-win-helper.exe');
    if (!appExe || !helperExe) {
      throw new Error(
        `[verify-dist-signatures] Portable .zip ${path.basename(absZip)} is missing expected signed executables (appExe=${Boolean(appExe)}, helperExe=${Boolean(helperExe)}).`
      );
    }
    const results = [];
    const expectedPairs = [
      { zipFile: appExe, unpackedFile: path.join(winUnpackedDir, 'PoE2 Companion.exe') },
      {
        zipFile: helperExe,
        unpackedFile: path.join(winUnpackedDir, 'resources', 'app.asar.unpacked', 'overlay', 'win-helper', 'poe2-win-helper.exe'),
      },
    ];
    for (const pair of expectedPairs) {
      const out = verifyBinarySignature(pair.zipFile, execSyncFn);
      if (fs.existsSync(pair.unpackedFile)) {
        const zipHash = sha256File(pair.zipFile);
        const unpackedHash = sha256File(pair.unpackedFile);
        if (zipHash !== unpackedHash) {
          throw new Error(
            `[verify-dist-signatures] Portable .zip binary ${path.basename(pair.zipFile)} does not match signed win-unpacked build (zip=${zipHash.slice(0, 12)}, unpacked=${unpackedHash.slice(0, 12)}).`
          );
        }
      }
      results.push({ file: `${absZip}!${path.relative(tmpDir, pair.zipFile)}`, output: out });
    }
    return results;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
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

function collectReleaseZips(rootDir = path.resolve(__dirname, '..')) {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const ver = String(pkg.version || '').trim();
  const distDir = path.join(rootDir, 'dist');
  const distEntries = fs.existsSync(distDir) ? fs.readdirSync(distDir) : [];
  return distEntries
    .filter((f) => /\.zip$/i.test(f) && (!ver || f.includes(ver)))
    .map((f) => path.join(distDir, f));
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
  const winUnpackedDir = path.join(rootDir, 'dist', 'win-unpacked');
  for (const zipPath of collectReleaseZips(rootDir)) {
    const zipResults = verifyPortableZipSignatures(zipPath, winUnpackedDir, execSyncFn);
    for (const zr of zipResults) {
      console.log(`[verify-dist-signatures] OK: ${path.relative(rootDir, zr.file)} (${zr.output})`);
      results.push(zr);
    }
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
  collectReleaseZips,
  verifyBinarySignature,
  verifyPortableZipSignatures,
  verifyDistSignatures,
};

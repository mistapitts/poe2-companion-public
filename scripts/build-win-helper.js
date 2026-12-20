const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const signWindowsBinary = require('./sign-win.js').default;

async function buildWinHelper() {
  if (process.platform !== 'win32') {
    console.log('[build-win-helper] Skipping on non-Windows platform.');
    return;
  }

  const rootDir = path.resolve(__dirname, '..');
  const srcPath = path.join(rootDir, 'overlay', 'win-helper', 'Poe2WinHelper.cs');
  const outPath = path.join(rootDir, 'overlay', 'win-helper', 'poe2-win-helper.exe');

  if (!fs.existsSync(srcPath)) {
    throw new Error(`[build-win-helper] Missing source file: ${srcPath}`);
  }

  const cscCandidates = [
    'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe',
    'C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe',
  ];
  const cscPath = cscCandidates.find((p) => fs.existsSync(p));
  if (!cscPath) {
    throw new Error('[build-win-helper] Could not find .NET Framework csc.exe');
  }

  const args = [
    '/nologo',
    '/optimize+',
    '/target:exe',
    '/platform:anycpu',
    `/out:${outPath}`,
    '/r:System.dll',
    '/r:System.Core.dll',
    '/r:System.Drawing.dll',
    '/r:System.Windows.Forms.dll',
    '/r:Microsoft.VisualBasic.dll',
    srcPath,
  ];

  console.log(`[build-win-helper] Compiling ${path.basename(outPath)}...`);
  const res = spawnSync(cscPath, args, { encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`[build-win-helper] csc.exe failed (exit ${res.status}):\n${res.stdout}\n${res.stderr}`);
  }

  console.log(`[build-win-helper] Built ${outPath} (${fs.statSync(outPath).size} bytes)`);

  // Sign the native helper with the exact same Microsoft Azure Artifact Signing flow
  if (process.env.SKIP_HELPER_SIGN !== '1') {
    await signWindowsBinary({ path: outPath });
  }
}

buildWinHelper().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});

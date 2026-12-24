const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

function loadLocalEnv() {
  const envPath = path.resolve(__dirname, '..', '.env');
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

function findNewestMatch(baseDir, relCandidates, filename) {
  if (!baseDir || !fs.existsSync(baseDir)) return null;
  const entries = fs.readdirSync(baseDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort()
    .reverse();

  for (const dirName of entries) {
    const pkgRoot = path.join(baseDir, dirName);
    for (const rel of relCandidates) {
      const full = path.join(pkgRoot, rel, filename);
      if (fs.existsSync(full)) return full;
    }
    const binDir = path.join(pkgRoot, 'bin');
    if (fs.existsSync(binDir)) {
      const subs = fs.readdirSync(binDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort()
        .reverse();
      for (const sub of subs) {
        const candidate = path.join(binDir, sub, 'x64', filename);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  return null;
}

function resolveSigningBinaries() {
  const localAppData = process.env.LOCALAPPDATA || '';
  const tsRoot = path.join(localAppData, 'TrustedSigning');

  const signtool =
    process.env.SIGNTOOL_PATH ||
    findNewestMatch(path.join(tsRoot, 'Microsoft.Windows.SDK.BuildTools'), ['bin\\x64'], 'signtool.exe');

  const dlib =
    process.env.AZURE_SIGN_DLIB_PATH ||
    findNewestMatch(path.join(tsRoot, 'Microsoft.Trusted.Signing.Client'), ['bin\\x64'], 'Azure.CodeSigning.Dlib.dll');

  return { signtool, dlib };
}

exports.default = async function signWindowsBinary(configuration) {
  loadLocalEnv();

  const filePath = configuration && configuration.path;
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error(`[sign-win] Missing target file to sign: ${filePath}`);
  }

  const required = [
    'AZURE_TENANT_ID',
    'AZURE_CLIENT_ID',
    'AZURE_CLIENT_SECRET',
    'AZURE_SIGN_ENDPOINT',
    'AZURE_SIGN_ACCOUNT',
    'AZURE_SIGN_PROFILE',
  ];
  const missing = required.filter((k) => !process.env[k]);

  if (missing.length > 0) {
    if (process.env.ALLOW_UNSIGNED_DEV === '1' && process.env.REQUIRE_CODE_SIGN !== '1') {
      console.log(`[sign-win] ALLOW_UNSIGNED_DEV=1 set and Azure Artifact Signing not configured (${missing.join(', ')}) — skipping signing for ${path.basename(filePath)}`);
      return;
    }
    throw new Error(
      `[sign-win] Refusing to produce unsigned binary ${path.basename(filePath)} — missing Azure Artifact Signing env vars: ${missing.join(', ')} (set ALLOW_UNSIGNED_DEV=1 only for local unsigned dev builds).`
    );
  }

  const { signtool, dlib } = resolveSigningBinaries();
  if (!signtool || !dlib) {
    throw new Error(
      `[sign-win] Missing Microsoft Trusted Signing binaries (signtool=${signtool || 'missing'}, dlib=${dlib || 'missing'}). ` +
      'Install Microsoft.Windows.SDK.BuildTools & Microsoft.Trusted.Signing.Client (or set SIGNTOOL_PATH / AZURE_SIGN_DLIB_PATH).'
    );
  }

  const metadataPath = path.join(os.tmpdir(), `azure-sign-meta-${process.pid}-${Date.now()}.json`);
  const metadata = {
    Endpoint: process.env.AZURE_SIGN_ENDPOINT,
    CodeSigningAccountName: process.env.AZURE_SIGN_ACCOUNT,
    CertificateProfileName: process.env.AZURE_SIGN_PROFILE,
    ExcludeCredentials: [
      'ManagedIdentityCredential',
      'WorkloadIdentityCredential',
      'SharedTokenCacheCredential',
      'VisualStudioCredential',
      'VisualStudioCodeCredential',
      'AzureCliCredential',
      'AzurePowerShellCredential',
      'AzureDeveloperCliCredential',
      'InteractiveBrowserCredential',
    ],
  };

  fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2), 'utf8');

  try {
    const absTarget = path.resolve(filePath);
    console.log(`[sign-win] Signing ${path.basename(absTarget)} via Microsoft Azure Artifact Signing...`);
    const signRes = spawnSync(
      signtool,
      [
        'sign',
        '/v',
        '/fd', 'SHA256',
        '/tr', 'http://timestamp.acs.microsoft.com',
        '/td', 'SHA256',
        '/dlib', dlib,
        '/dmdf', metadataPath,
        absTarget,
      ],
      { stdio: 'inherit', env: process.env }
    );

    if (signRes.error) throw signRes.error;
    if (signRes.status !== 0) {
      throw new Error(`[sign-win] signtool sign failed for ${absTarget} (exit code ${signRes.status})`);
    }

    const verifyRes = spawnSync(signtool, ['verify', '/pa', absTarget], { stdio: 'inherit' });
    if (verifyRes.error) throw verifyRes.error;
    if (verifyRes.status !== 0) {
      throw new Error(`[sign-win] Signature verification failed for ${absTarget} (exit code ${verifyRes.status})`);
    }
  } finally {
    try { fs.unlinkSync(metadataPath); } catch (_) {}
  }
};

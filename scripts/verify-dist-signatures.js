'use strict';

// Checks a finished Windows build in dist/ against the source tree before anything is published:
// signatures, app resources, the Electron runtime, the contents of all three downloads, the
// unversioned aliases and the SHA-256 manifest. Any difference ends with a non-zero exit code.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { isDeepStrictEqual } = require('util');
const { spawnSync } = require('child_process');

const HELPER_PATH = 'overlay/win-helper/poe2-win-helper.exe';
// electron-builder adds this to win-unpacked and the installers after the .zip is made, and may
// sign the copies separately.
const ELEVATE_PATH = 'resources/elevate.exe';
const MANIFEST_NAME = 'SHA256SUMS.txt';
// Fields electron-builder strips from the packaged package.json.
const BUILD_ONLY_FIELDS = ['scripts', 'keywords', 'devDependencies', 'build'];
// Never packaged by electron-builder, so never expected in the build.
const IGNORED_SOURCE_NAMES = /^(?:\.DS_Store|Thumbs\.db)$/i;
// The same for the files of a dependency: its tests and examples, hidden files and a few others.
const IGNORED_DEPENDENCY_FILES = /^(?:test|tests|powered-test|example|examples)\/|^karma\.conf\.js$|(?:^|\/)(?:\.[^/]*|node_modules|__tests__|package-lock\.json|electron-builder\.json)(?:\/|$)/;

function fail(message) {
  throw new Error(`[verify-dist] ${message}`);
}

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function sha256File(filePath) {
  return sha256(fs.readFileSync(filePath));
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function requireFile(filePath, label) {
  if (!fs.existsSync(filePath)) fail(`Missing ${label}: ${filePath}`);
  return filePath;
}

// Relative paths with forward slashes, the way .asar and .zip store them.
function listFiles(dir, prefix = '') {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listFiles(path.join(dir, entry.name), rel));
    else out.push(rel);
  }
  return out;
}

function verifyBinarySignature(filePath, execSyncFn = spawnSync) {
  const absPath = path.resolve(filePath);
  if (!fs.existsSync(absPath)) fail(`Missing expected release binary: ${absPath}`);
  const env = { ...process.env, POE2_VERIFY_BIN: absPath };
  // A PowerShell 7 module path makes Windows PowerShell fail to load Get-AuthenticodeSignature.
  for (const key of Object.keys(env)) if (/^PSModulePath$/i.test(key)) delete env[key];
  const res = execSyncFn(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '$sig = Get-AuthenticodeSignature -LiteralPath $env:POE2_VERIFY_BIN; $subj = if ($sig.SignerCertificate) { $sig.SignerCertificate.Subject } else { "" }; Write-Output ("STATUS=" + $sig.Status + " SUBJECT=" + $subj); if ($sig.Status -ne "Valid") { exit 1 }',
    ],
    { encoding: 'utf8', windowsHide: true, env }
  );
  if (res.error) throw res.error;
  if (res.status !== 0) {
    fail(`Invalid or missing Authenticode signature on ${absPath}:\n${(res.stdout || '').trim()} ${(res.stderr || '').trim()}`);
  }
  return (res.stdout || '').trim();
}

// electron-builder signs the already signed helper again while packaging, so the two copies differ
// only in the parts Authenticode itself leaves out: checksum, certificate pointer, certificate.
function hashWithoutSignature(data) {
  const pe = data.length > 0x40 && data.toString('latin1', 0, 2) === 'MZ' ? data.readUInt32LE(0x3c) : 0;
  if (!pe || pe + 24 + 152 > data.length || data.toString('latin1', pe, pe + 4) !== 'PE\0\0') return sha256(data);
  const optional = pe + 24;
  const isPe32Plus = data.readUInt16LE(optional) === 0x20b;
  const certPointer = optional + (isPe32Plus ? 112 : 96) + 4 * 8;
  const copy = Buffer.from(data);
  const certOffset = copy.readUInt32LE(certPointer);
  copy.fill(0, optional + 64, optional + 68);
  copy.fill(0, certPointer, certPointer + 8);
  return sha256(certOffset ? copy.subarray(0, certOffset) : copy);
}

function readAsar(asarPath) {
  const buf = fs.readFileSync(asarPath);
  const files = new Map();
  try {
    const dataStart = 8 + buf.readUInt32LE(4);
    const header = JSON.parse(buf.toString('utf8', 16, 16 + buf.readUInt32LE(12)));
    const walk = (node, prefix) => {
      for (const [name, entry] of Object.entries(node.files)) {
        const rel = prefix ? `${prefix}/${name}` : name;
        if (entry.files) {
          walk(entry, rel);
        } else if (entry.unpacked) {
          files.set(rel, { unpacked: true });
        } else {
          const start = dataStart + Number(entry.offset);
          files.set(rel, { unpacked: false, data: buf.subarray(start, start + entry.size) });
        }
      }
    };
    walk(header, '');
  } catch (err) {
    fail(`Could not read ${asarPath}: ${err.message}`);
  }
  return files;
}

function readZip(zipPath) {
  const buf = fs.readFileSync(zipPath);
  const files = new Map();
  try {
    const end = buf.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
    if (end < 0) throw new Error('not a .zip archive');
    const count = buf.readUInt16LE(end + 10);
    let pos = buf.readUInt32LE(end + 16);
    for (let i = 0; i < count; i += 1) {
      if (buf.readUInt32LE(pos) !== 0x02014b50) throw new Error('damaged file list');
      const method = buf.readUInt16LE(pos + 10);
      const packedSize = buf.readUInt32LE(pos + 20);
      const nameLength = buf.readUInt16LE(pos + 28);
      const localHeader = buf.readUInt32LE(pos + 42);
      const name = buf.toString('utf8', pos + 46, pos + 46 + nameLength).replace(/\\/g, '/');
      pos += 46 + nameLength + buf.readUInt16LE(pos + 30) + buf.readUInt16LE(pos + 32);
      if (name.endsWith('/')) continue;
      if (files.has(name)) throw new Error(`${name} is in the archive twice`);
      if (method !== 0 && method !== 8) throw new Error(`${name} uses an unsupported compression method`);
      const start = localHeader + 30 + buf.readUInt16LE(localHeader + 26) + buf.readUInt16LE(localHeader + 28);
      const packed = buf.subarray(start, start + packedSize);
      files.set(name, sha256(method === 8 ? zlib.inflateRawSync(packed) : packed));
    }
  } catch (err) {
    fail(`Could not read ${zipPath}: ${err.message}`);
  }
  return files;
}

// Both installers carry the whole app as one stored .7z, so its file list can be checked without
// running or unpacking them. The list has CRC-32 values; the installers' own signatures cover the rest.
function readInstaller(exePath, sevenZip) {
  const buf = fs.readFileSync(exePath);
  const magic = Buffer.from('377abcaf271c', 'hex');
  let start = buf.indexOf(magic);
  while (start >= 0 && !(start + 32 <= buf.length && zlib.crc32(buf.subarray(start + 12, start + 32)) === buf.readUInt32LE(start + 8))) {
    start = buf.indexOf(magic, start + 1);
  }
  if (start < 0) fail(`${path.basename(exePath)} does not contain the app package.`);
  const size = 32 + Number(buf.readBigUInt64LE(start + 12) + buf.readBigUInt64LE(start + 20));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-verify-'));
  try {
    const payload = path.join(tmpDir, 'app.7z');
    fs.writeFileSync(payload, buf.subarray(start, start + size));
    const run = (args) => {
      const res = spawnSync(sevenZip, args, { windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
      if (res.error) throw res.error;
      if (res.status !== 0) fail(`Could not read the app package in ${path.basename(exePath)}: ${res.stderr}`);
      return res.stdout;
    };
    const files = new Map();
    for (const block of run(['l', '-slt', '-ba', payload]).toString('utf8').split(/\r?\n\r?\n/)) {
      const name = (block.match(/^Path = (.+?)\r?$/m) || [])[1];
      if (!name || /^Attributes = D/m.test(block)) continue;
      // An empty file has no checksum in the list.
      files.set(name.replace(/\\/g, '/'), parseInt((block.match(/^CRC = ([0-9A-F]{8})/m) || [])[1] || '0', 16));
    }
    const elevate = files.has(ELEVATE_PATH) ? run(['e', '-so', payload, ELEVATE_PATH.replace(/\//g, path.sep)]) : null;
    return { files, elevate };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function releaseNames(productName, version) {
  return {
    setup: `${productName} Setup ${version}.exe`,
    portable: `${productName} ${version}.exe`,
    zip: `${productName}-${version}-win.zip`,
  };
}

// The files to upload. GitHub changes names with spaces, so the versioned files themselves are not uploaded.
const DOWNLOAD_ALIASES = {
  'PoE2-Companion-Setup.exe': 'setup',
  'PoE2-Companion-Portable.exe': 'portable',
  'PoE2-Companion-Portable-Win64.zip': 'zip',
};

function expandPatterns(rootDir, patterns) {
  return patterns.flatMap((pattern) => {
    const dir = pattern.match(/^([^*]+)\/\*\*\/\*$/);
    if (!dir && pattern.includes('*')) fail(`Cannot check the build pattern "${pattern}" in package.json.`);
    if (!dir) return [pattern];
    return listFiles(path.join(rootDir, dir[1]), dir[1]).filter((rel) => !IGNORED_SOURCE_NAMES.test(path.basename(rel)));
  });
}

function parsePackagePath(rel) {
  const match = rel.match(/^(.*node_modules\/((?:@[^/]+\/)?[^/]+))\/(.+)$/);
  return match && { dir: match[1], name: match[2], file: match[3] };
}

/** The files Node can load when something requires or imports this installed package. */
function entryPoints(dir) {
  const { main, exports } = readJson(path.join(dir, 'package.json'));
  const base = path.posix.normalize(main || 'index.js').replace(/\/$/, '');
  const mains = [base, `${base}.js`, `${base}.json`, `${base}.node`, `${base}/index.js`, `${base}/index.json`, 'index.js'];
  const targets = (value) => (typeof value === 'string' ? [value] : Object.values(value || {}).flatMap(targets));
  const isFile = (file) => fs.statSync(path.join(dir, file), { throwIfNoEntry: false })?.isFile();
  const exported = targets(exports).map((file) => path.posix.normalize(file)).filter((file) => !/\.d\.[cm]?ts$/.test(file) && isFile(file));
  return [...new Set([mains.find(isFile), ...exported].filter(Boolean))];
}

/**
 * Every file of this installed package that Node could load. Code also reads data files next to it, so the entry
 * points alone would not do.
 */
function loadableFiles(dir) {
  const files = listFiles(dir).filter((file) => /\.(?:[cm]?js|json|node)$/.test(file) && !IGNORED_DEPENDENCY_FILES.test(file));
  return new Set([...entryPoints(dir), ...files]);
}

function verifyAppResources({ rootDir, unpackedDir }) {
  const pkg = readJson(path.join(rootDir, 'package.json'));
  const asarPath = requireFile(path.join(unpackedDir, 'resources', 'app.asar'), 'packaged app');
  const looseDir = `${asarPath}.unpacked`;
  const packaged = readAsar(asarPath);

  const wanted = new Set(expandPatterns(rootDir, pkg.build.files));
  wanted.add(HELPER_PATH);
  for (const rel of wanted) if (!packaged.has(rel)) fail(`The packaged app is missing ${rel}.`);

  // electron-builder may nest a dependency differently than npm did, so dependencies are matched
  // by name and version instead of by folder.
  const installed = new Map();
  for (const [dir, entry] of Object.entries(readJson(path.join(rootDir, 'package-lock.json')).packages)) {
    if (!dir || entry.dev || (entry.optional && !fs.existsSync(path.join(rootDir, dir)))) continue;
    installed.set(`${dir.split('node_modules/').pop()}@${entry.version}`, dir);
  }
  const packagedIds = new Map();
  for (const [rel, entry] of packaged) {
    const dep = parsePackagePath(rel);
    if (dep && dep.file === 'package.json') packagedIds.set(dep.dir, `${dep.name}@${JSON.parse(entry.data.toString('utf8')).version}`);
  }
  const included = new Set(packagedIds.values());
  for (const id of installed.keys()) if (!included.has(id)) fail(`The packaged app is missing the dependency ${id}.`);
  for (const [dir, id] of packagedIds) {
    for (const file of installed.has(id) ? loadableFiles(path.join(rootDir, installed.get(id))) : []) {
      if (!packaged.has(`${dir}/${file}`)) fail(`The packaged app is missing ${file} of the dependency ${id}.`);
    }
  }

  const mustBeLoose = new Set([...expandPatterns(rootDir, pkg.build.asarUnpack), HELPER_PATH]);
  for (const [rel, entry] of packaged) {
    const dep = parsePackagePath(rel);
    const sourceDir = dep && installed.get(packagedIds.get(dep.dir));
    if (dep ? !sourceDir : !wanted.has(rel)) fail(`The packaged app contains an unexpected file: ${rel}`);
    // Windows programs and Lua cannot read files that are inside the archive.
    if (mustBeLoose.has(rel) && !entry.unpacked) fail(`${rel} must be stored outside app.asar.`);
    const data = entry.unpacked ? fs.readFileSync(requireFile(path.join(looseDir, rel), 'unpacked app file')) : entry.data;
    const sourcePath = path.join(rootDir, dep ? `${sourceDir}/${dep.file}` : rel);
    if (!fs.existsSync(sourcePath)) fail(`The packaged app contains a file that is not in the source: ${rel}`);
    const source = fs.readFileSync(sourcePath);

    let matches;
    if (rel === 'package.json') {
      const expected = { ...pkg };
      for (const field of BUILD_ONLY_FIELDS) delete expected[field];
      const actual = JSON.parse(data.toString('utf8'));
      if (actual.version !== pkg.version) fail(`The packaged app is version ${actual.version}, expected ${pkg.version}.`);
      matches = isDeepStrictEqual(actual, expected);
    } else if (dep && dep.file === 'package.json') {
      // electron-builder removes some fields here too, but never adds or changes one.
      const original = JSON.parse(source.toString('utf8'));
      matches = Object.entries(JSON.parse(data.toString('utf8'))).every(([key, value]) => isDeepStrictEqual(value, original[key]));
    } else if (rel === HELPER_PATH) {
      matches = hashWithoutSignature(data) === hashWithoutSignature(source);
    } else {
      matches = data.equals(source);
    }
    if (!matches) fail(`The packaged ${rel} does not match the source tree.`);
  }
  return packaged;
}

function verifyUnpackedApp({ rootDir, unpackedDir, productName }) {
  const packaged = verifyAppResources({ rootDir, unpackedDir });
  const runtimeDir = path.join(rootDir, 'node_modules', 'electron', 'dist');
  const allowed = new Set([`${productName}.exe`, 'resources/app.asar', 'resources/app-update.yml', ELEVATE_PATH]);
  for (const [rel, entry] of packaged) if (entry.unpacked) allowed.add(`resources/app.asar.unpacked/${rel}`);

  for (const rel of listFiles(requireFile(runtimeDir, 'Electron runtime'))) {
    // Renamed to the app and edited, or left out of packaged apps on purpose.
    if (rel === 'electron.exe' || rel === 'version' || rel === 'resources/default_app.asar') continue;
    const target = rel === 'LICENSE' ? 'LICENSE.electron.txt' : rel;
    allowed.add(target);
    if (sha256File(requireFile(path.join(unpackedDir, target), 'Electron runtime file')) !== sha256File(path.join(runtimeDir, rel))) {
      fail(`${target} does not match the installed Electron runtime.`);
    }
  }
  requireFile(path.join(unpackedDir, `${productName}.exe`), 'app executable');
  for (const rel of listFiles(unpackedDir)) if (!allowed.has(rel)) fail(`Unexpected file in win-unpacked: ${rel}`);
}

function verifyDownload(filePath, contents, unpackedDir, digest) {
  const label = path.basename(filePath);
  const built = new Set(listFiles(unpackedDir));
  built.delete(ELEVATE_PATH);
  for (const rel of built) {
    if (!contents.has(rel)) fail(`${label} is missing ${rel}.`);
    if (contents.get(rel) !== digest(fs.readFileSync(path.join(unpackedDir, rel)))) fail(`${rel} in ${label} does not match win-unpacked.`);
  }
  for (const rel of contents.keys()) if (rel !== ELEVATE_PATH && !built.has(rel)) fail(`${label} contains an unexpected file: ${rel}`);
}

function verifyPortableZip(zipPath, unpackedDir) {
  const contents = readZip(zipPath);
  if (contents.has(ELEVATE_PATH)) fail(`${path.basename(zipPath)} contains an unexpected file: ${ELEVATE_PATH}`);
  verifyDownload(zipPath, contents, unpackedDir, sha256);
}

function verifyInstaller(exePath, unpackedDir, sevenZip) {
  const { files, elevate } = readInstaller(exePath, sevenZip);
  verifyDownload(exePath, files, unpackedDir, zlib.crc32);
  if (!elevate) return;
  const built = requireFile(path.join(unpackedDir, ELEVATE_PATH), 'elevation helper');
  if (hashWithoutSignature(elevate) !== hashWithoutSignature(fs.readFileSync(built))) fail(`${ELEVATE_PATH} in ${path.basename(exePath)} does not match win-unpacked.`);
}

function verifySignatures(files, checkSignature, log) {
  const signers = new Set();
  for (const file of files) {
    const summary = String(checkSignature(file));
    log(`[verify-dist] Signed: ${path.basename(file)} (${summary})`);
    signers.add(summary.replace(/^.*SUBJECT=/, ''));
  }
  if (signers.size !== 1) fail(`The release files are signed by different publishers: ${[...signers].join(' | ')}`);
}

function rejectStrayDownloads(distDir, productName, version, expected) {
  for (const entry of fs.readdirSync(distDir, { withFileTypes: true })) {
    const name = entry.name;
    if (!entry.isFile() || expected.has(name) || !/\.(?:exe|msi|msix|appx|dll|com|scr|bat|cmd|ps1|zip|7z)$/i.test(name)) continue;
    const other = (name.match(/\d+\.\d+\.\d+(?:-[\w.]+?)?(?=\.exe$|-win\.zip$)/) || [])[0];
    // Builds of earlier versions stay in dist/ and are not part of this release.
    if (other && other !== version && Object.values(releaseNames(productName, other)).includes(name)) continue;
    fail(`Unexpected file in dist: ${name}. Move it out of dist before releasing.`);
  }
}

function writeManifest(distDir, names) {
  const lines = names.map((name) => `${sha256File(path.join(distDir, name))}  ${name}\n`);
  fs.writeFileSync(path.join(distDir, MANIFEST_NAME), lines.join(''), 'utf8');
}

function verifyManifest(distDir, names) {
  const listed = new Map();
  for (const line of fs.readFileSync(requireFile(path.join(distDir, MANIFEST_NAME), 'SHA-256 manifest'), 'utf8').split(/\r?\n/)) {
    if (!line) continue;
    const parts = line.match(/^([0-9a-f]{64}) {2}(.+)$/);
    if (!parts || listed.has(parts[2])) fail(`${MANIFEST_NAME} has an invalid line: ${line}`);
    listed.set(parts[2], parts[1]);
  }
  for (const name of names) {
    if (!listed.has(name)) fail(`${MANIFEST_NAME} does not list ${name}.`);
    if (listed.get(name) !== sha256File(path.join(distDir, name))) fail(`${name} does not match ${MANIFEST_NAME}.`);
    listed.delete(name);
  }
  if (listed.size) fail(`${MANIFEST_NAME} lists files that are not part of this release: ${[...listed.keys()].join(', ')}`);
}

/**
 * finalize: right after a build, also copy the versioned files to the download names in the README
 * and write the manifest. Without it, both must already be there and match.
 * signed: false checks an unsigned development build, which has no downloads or manifest.
 * Returns the names of the files to upload together with the manifest.
 */
async function verifyRelease({
  rootDir = path.resolve(__dirname, '..'),
  checkSignature = verifyBinarySignature,
  sevenZip,
  finalize = false,
  signed = true,
  log = console.log,
} = {}) {
  const { version, build: { productName } } = readJson(path.join(rootDir, 'package.json'));
  const distDir = path.join(rootDir, 'dist');
  const unpackedDir = requireFile(path.join(distDir, 'win-unpacked'), 'unpacked app');
  const names = releaseNames(productName, version);
  for (const [kind, name] of Object.entries(names)) requireFile(path.join(distDir, name), `${kind} download for v${version}`);

  verifyUnpackedApp({ rootDir, unpackedDir, productName });
  verifyPortableZip(path.join(distDir, names.zip), unpackedDir);
  // The same 7-Zip electron-builder has just packed the installers with.
  const sevenZipPath = sevenZip || await require('app-builder-lib/out/toolsets/7zip').getPath7za();
  verifyInstaller(path.join(distDir, names.setup), unpackedDir, sevenZipPath);
  verifyInstaller(path.join(distDir, names.portable), unpackedDir, sevenZipPath);

  if (!signed) {
    log('[verify-dist] Unsigned development build: contents match the source. Do not publish it.');
    return [];
  }

  const elevate = path.join(unpackedDir, ELEVATE_PATH);
  verifySignatures([
    path.join(distDir, names.setup),
    path.join(distDir, names.portable),
    path.join(unpackedDir, `${productName}.exe`),
    path.join(unpackedDir, 'resources', 'app.asar.unpacked', HELPER_PATH),
    path.join(rootDir, HELPER_PATH),
    ...(fs.existsSync(elevate) ? [elevate] : []),
  ], checkSignature, log);

  const downloads = Object.keys(DOWNLOAD_ALIASES);
  for (const download of downloads) {
    const versioned = names[DOWNLOAD_ALIASES[download]];
    const downloadPath = path.join(distDir, download);
    if (finalize) fs.copyFileSync(path.join(distDir, versioned), downloadPath);
    if (sha256File(requireFile(downloadPath, 'download')) !== sha256File(path.join(distDir, versioned))) fail(`${download} is not a copy of ${versioned}.`);
  }
  rejectStrayDownloads(distDir, productName, version, new Set([...Object.values(names), ...downloads]));

  if (finalize) writeManifest(distDir, downloads);
  verifyManifest(distDir, downloads);
  log(`[verify-dist] v${version} is complete and matches the source. Upload ${MANIFEST_NAME} and the ${downloads.length} files it lists.`);
  return downloads;
}

if (require.main === module) {
  // Only a build may be an unsigned development one. Run on its own, this is the check before an upload.
  const finalize = process.argv.includes('--finalize');
  verifyRelease({
    finalize,
    signed: !finalize || process.env.ALLOW_UNSIGNED_DEV !== '1' || process.env.REQUIRE_CODE_SIGN === '1',
  }).catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}

module.exports = { DOWNLOAD_ALIASES, hashWithoutSignature, readAsar, verifyAppResources, verifyBinarySignature, verifyInstaller, verifyPortableZip, verifyRelease };

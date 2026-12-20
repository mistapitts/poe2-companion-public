const fs = require('fs');
const path = require('path');

const REQUIRED_TERMS_VERSION = '1.0.0';
const REQUIRED_PRIVACY_VERSION = '1.0.0';

function defaultLegalAcceptance() {
  return {
    accepted: false,
    termsVersion: '',
    privacyVersion: '',
    acceptedAtUtc: '',
    appVersion: '',
    edition: 'public',
  };
}

function hasCurrentLegalAcceptance(config) {
  const acceptance = config?.legalAcceptance;
  return acceptance?.accepted === true &&
    acceptance.termsVersion === REQUIRED_TERMS_VERSION &&
    acceptance.privacyVersion === REQUIRED_PRIVACY_VERSION &&
    acceptance.edition === 'public' &&
    typeof acceptance.appVersion === 'string' && Boolean(acceptance.appVersion) &&
    typeof acceptance.acceptedAtUtc === 'string' && Number.isFinite(Date.parse(acceptance.acceptedAtUtc));
}

function makeLegalAcceptance(confirmed, appVersion, now = new Date()) {
  if (confirmed !== true) throw new Error('Please check the agreement before accepting.');
  return {
    accepted: true,
    termsVersion: REQUIRED_TERMS_VERSION,
    privacyVersion: REQUIRED_PRIVACY_VERSION,
    acceptedAtUtc: now.toISOString(),
    appVersion: String(appVersion),
    edition: 'public',
  };
}

function legalStatus(config) {
  return {
    accepted: hasCurrentLegalAcceptance(config),
    acceptance: { ...defaultLegalAcceptance(), ...(config?.legalAcceptance || {}) },
    termsVersion: REQUIRED_TERMS_VERSION,
    privacyVersion: REQUIRED_PRIVACY_VERSION,
    jitSeen: { screenCapture: false, voiceDictation: false, ...(config?.jitSeen || {}) },
  };
}

// Fixed bundle paths only. Renderer callers cannot supply a filesystem path.
const documents = Object.freeze({
  terms: { title: 'Terms of Use', files: ['docs/TERMS_OF_USE.md'] },
  privacy: { title: 'Privacy & Data Notice', files: ['docs/PRIVACY_NOTICE.md'] },
  licenses: { title: 'Third-Party Licenses', files: ['LICENSE', 'THIRD_PARTY_NOTICES.txt'] },
});

function readLegalDocument(kind, root = path.resolve(__dirname, '..')) {
  const document = typeof kind === 'string' && Object.hasOwn(documents, kind) ? documents[kind] : null;
  if (!document) return { ok: false, error: 'Unknown legal document.' };
  try {
    const text = document.files.map((file) => fs.readFileSync(path.resolve(root, file), 'utf8')).join('\n\n');
    return { ok: true, title: document.title, text };
  } catch {
    return { ok: false, error: 'This bundled document is unavailable. Please reinstall from the official Public Edition release.' };
  }
}

module.exports = {
  REQUIRED_TERMS_VERSION,
  REQUIRED_PRIVACY_VERSION,
  defaultLegalAcceptance,
  hasCurrentLegalAcceptance,
  makeLegalAcceptance,
  legalStatus,
  readLegalDocument,
};

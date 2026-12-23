const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * Which folders the Local Agent Inbox may use.
 *
 * Questions hold the player's build, pictures and voice, so a folder is only used when it really is on this PC,
 * and a question is never sent to another folder than the chosen one.
 */

const AGENT_FEATURES = {
  askAi: { key: 'askAi', label: 'Ask AI', desc: 'General questions, hovered items, screenshots, and voice clips' },
  goalTriage: { key: 'goalTriage', label: 'Quick Goal Help', desc: '"I keep dying", "Bosses take too long", and budget triage' },
  upgradeShopper: { key: 'upgradeShopper', label: 'Upgrade Shopper', desc: '4-option A/B/C/D gear shopping plan' },
  buildCoach: { key: 'buildCoach', label: 'Build Coach', desc: 'Interactive build chat, supports, passives, and what-if questions' },
};
const AGENT_FEATURE_KEYS = Object.keys(AGENT_FEATURES);

const NETWORK_PATH_RE = /^[\\/]{2}/;

function getDefaultInboxDir() {
  return path.join(os.homedir(), 'Documents', 'PoE2-Companion-Inbox');
}

/** Folders to use, best first, when the saved main inbox cannot be used. Also carries the app's data folder along. */
function fallbackInboxDirs(dataDir) {
  return Object.assign([
    getDefaultInboxDir(),
    path.join(dataDir, 'agent-inbox'),
    path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'PoE2-Companion-Inbox'),
    // Always a drive of this PC, even when Windows keeps every user folder on a server.
    path.join(process.env.SystemDrive ? `${process.env.SystemDrive}\\` : os.tmpdir(), 'PoE2-Companion-Inbox'),
  ], { dataDir });
}

/**
 * Why this folder can never be an inbox, or '' if it can. Creates nothing, and does not touch a network path.
 * The spelling is checked after resolving it (`\/server`, `//server` and `\\?\UNC\server` are all network paths),
 * and then the real location, because a mapped drive or a link can lead to the network as well.
 */
function unsupportedFolderReason(raw) {
  const text = String(raw || '').trim();
  if (!text) return 'No folder is set.';
  if (text.includes('\0')) return 'The folder path contains a NUL character.';
  const resolved = path.resolve(text);
  if (NETWORK_PATH_RE.test(text) || NETWORK_PATH_RE.test(resolved)) {
    return 'Network (UNC) and device paths are not supported. Choose a folder on this PC.';
  }
  // `my-inbox` would end up inside the app's own folder, and `%USERPROFILE%` or `~` in a folder of that name.
  if (process.platform === 'win32' ? !/^[a-z]:[\\/]/i.test(text) : !path.isAbsolute(text)) {
    return 'Enter the full path of the folder, starting with its drive letter.';
  }
  try {
    let existing = resolved;
    while (!fs.existsSync(existing) && path.dirname(existing) !== existing) existing = path.dirname(existing);
    if (NETWORK_PATH_RE.test(fs.realpathSync.native(existing))) {
      return 'This folder is on a network drive. Choose a folder on this PC.';
    }
  } catch {
    // The drive is missing or locked. Whoever uses the folder finds that out and says so.
  }
  return '';
}

/** Why one of these folders can never be used, or ''. A folder inside an inbox can be a link to the network. */
function unsupportedDirsReason(dirs) {
  return dirs.reduce((found, dir) => found || unsupportedFolderReason(dir), '');
}

/** Creates the folder if needed and tries to write to it. Returns why that is not possible, or ''. */
function unusableFolderReason(dir, onCreated = () => {}) {
  try {
    // Windows refuses to make a drive root such as D:\, also when it exists.
    const firstCreated = fs.existsSync(dir) && fs.statSync(dir).isDirectory() ? '' : fs.mkdirSync(dir, { recursive: true });
    // Windows returns it with a \\?\ prefix.
    if (firstCreated) onCreated({ dir, firstCreated: firstCreated.replace(/^\\\\\?\\/, '') });
    const probe = path.join(dir, `.poe2_write_probe_${process.pid}.tmp`);
    fs.writeFileSync(probe, 'ok', 'utf8');
    fs.unlinkSync(probe);
    return '';
  } catch (err) {
    if (err.code === 'EEXIST' || err.code === 'ENOTDIR') return 'This path is a file, not a folder.';
    return `The app cannot open or write to this folder (${err.code || err.message}).`;
  }
}

/**
 * What is wrong with the first of these folders that cannot be used right now, or ''. Names that folder: it can be the
 * answers folder that is gone while the inbox itself is fine.
 */
function folderProblem(...dirs) {
  for (const dir of dirs) {
    const reason = unsupportedFolderReason(dir) || unusableFolderReason(path.resolve(dir));
    if (reason) return `The folder ${dir} cannot be used. ${reason}`;
  }
  return '';
}

/** The folders of an inbox. Its agent reads questions from one and writes answers to the other. */
function inboxDirs(root, answersDir = '') {
  return [root, path.join(root, 'questions'), answersDir || path.join(root, 'answers')];
}

/** The same for every spelling of a folder: letter case, short names and links. */
function folderKey(dir) {
  const resolved = path.resolve(dir);
  try {
    return fs.realpathSync.native(resolved).toLowerCase();
  } catch {
    return resolved.toLowerCase();
  }
}

/** Whether two folders are the same, or one of them is inside the other. */
function foldersOverlap(a, b) {
  const isWithin = (child, parent) => {
    const rel = path.relative(folderKey(parent), folderKey(child));
    return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`);
  };
  return isWithin(a, b) || isWithin(b, a);
}

function removeCreatedFolder({ dir, firstCreated }) {
  for (let current = dir; current.length >= firstCreated.length; current = path.dirname(current)) {
    try { fs.rmdirSync(current); } catch { return; }
  }
}

/** Every folder in these settings, including feature folders that single-inbox mode does not use right now. */
function listConfiguredFolders(cfg) {
  const inboxDir = String(cfg.agentInboxDir || '').trim() || getDefaultInboxDir();
  const answersDir = String(cfg.agentAnswersDir || '').trim();
  const folders = [{
    field: 'agentInboxDir', feature: 'global', path: inboxDir, active: true,
    use: answersDir ? inboxDirs(inboxDir).slice(0, 2) : inboxDirs(inboxDir),
  }];
  if (answersDir) folders.push({ field: 'agentAnswersDir', feature: 'global', path: answersDir, active: true, use: [answersDir] });
  for (const key of AGENT_FEATURE_KEYS) {
    const root = String(cfg.agentFeatureInboxes?.[key] || '').trim();
    if (!root) continue;
    folders.push({
      field: `agentFeatureInboxes.${key}`, feature: key, path: root, active: cfg.agentSingleInbox === false,
      use: inboxDirs(root),
    });
  }
  return folders;
}

/**
 * Checks complete settings before they are saved: `[{ field, feature, path, reason }]`, empty when all is well.
 * Folders in use are created and written to. If anything is wrong, the folders made for the check are removed again.
 */
function findInvalidInboxes(cfg) {
  const folders = listConfiguredFolders(cfg);
  const describe = ({ field, feature, path: folder }, reason) => ({ field, feature, path: folder, reason });
  // Nothing on disk is touched until every path is known to be local.
  const unsupported = folders.map((folder) => describe(folder, unsupportedDirsReason([folder.path, ...folder.use]))).filter((folder) => folder.reason);
  if (unsupported.length) return unsupported;

  const created = [];
  const unusable = [];
  for (const folder of folders.filter(({ active }) => active)) {
    const reason = folder.use.reduce((found, dir) => found || unusableFolderReason(path.resolve(dir), (made) => created.push(made)), '');
    if (reason) unusable.push(describe(folder, reason));
  }
  if (unusable.length) created.reverse().forEach(removeCreatedFolder);
  return unusable;
}

/**
 * Turns saved settings into ones the app can start with, whatever they contain. The main inbox falls back to a
 * local folder. A feature with its own folder is paused instead: its questions were meant for one agent only.
 * It is not paused for a folder that is only missing right now, because that one works again once it is back.
 * `alsoWatch` names the folders that may still hold questions or answers although they are not in use right now.
 */
function resolveInboxSettings(cfg, fallbackDirs) {
  const notices = [];
  const pausedFeatures = {};
  const chosenInbox = String(cfg.agentInboxDir || '').trim() || getDefaultInboxDir();
  const chosenAnswers = String(cfg.agentAnswersDir || '').trim();
  const singleInbox = cfg.agentSingleInbox !== false;
  const isLocal = (dir) => !unsupportedFolderReason(dir);
  const isChosenInboxLocal = isLocal(chosenInbox);

  const featureInboxes = {};
  const savedFeatureDirs = [];
  const otherAgentDirs = [];
  for (const key of AGENT_FEATURE_KEYS) {
    const root = String(cfg.agentFeatureInboxes?.[key] || '').trim();
    const reason = root ? unsupportedDirsReason(inboxDirs(root)) : '';
    // Naming the main inbox means the main agent, also while another folder stands in for it.
    const isMain = Boolean(root && !reason && isChosenInboxLocal && folderKey(root) === folderKey(chosenInbox));
    featureInboxes[key] = reason || isMain ? '' : root;
    if (root && !reason) savedFeatureDirs.push(root);
    if (featureInboxes[key] && !singleInbox) otherAgentDirs.push(root);
    if (reason && !singleInbox) pausedFeatures[key] = `The folder ${root} cannot be used. ${reason}`;
  }

  let inboxDir = chosenInbox;
  let answersDir = chosenAnswers;
  const answersProblem = answersDir ? folderProblem(answersDir) : '';
  if (answersProblem) answersDir = '';
  const inboxProblem = folderProblem(...inboxDirs(inboxDir, answersDir));
  if (inboxProblem) {
    // A stand-in must not be a folder that another agent reads.
    const standIns = fallbackDirs.filter((dir) => !otherAgentDirs.some((root) => foldersOverlap(dir, root)));
    inboxDir = standIns.find((dir) => !folderProblem(...inboxDirs(dir, answersDir))) || standIns.find(isLocal) || fallbackDirs.find(isLocal);
    notices.push({ feature: 'global', message: `Agent inbox: ${inboxProblem} Until that is fixed, questions go to ${inboxDir}.` });
  }
  if (answersProblem) {
    notices.push({ feature: 'global', message: `Answers folder: ${answersProblem} Until that is fixed, answers are read from ${path.join(inboxDir, 'answers')}.` });
  }

  // A folder known to be on the network is left out here, so that it is not probed at every look for answers. So is the
  // last stand-in: every Windows user can write to it, and the app has a record of it if it ever used it.
  const alsoWatch = {
    inboxDirs: [chosenInbox, ...savedFeatureDirs, ...fallbackDirs.slice(0, -1)].filter(isLocal),
    answersDirs: [chosenAnswers].filter(isLocal),
  };
  return { inboxDir, answersDir, singleInbox, featureInboxes, pausedFeatures, notices, alsoWatch, dataDir: fallbackDirs.dataDir };
}

module.exports = {
  AGENT_FEATURES,
  AGENT_FEATURE_KEYS,
  getDefaultInboxDir,
  fallbackInboxDirs,
  unsupportedFolderReason,
  unsupportedDirsReason,
  unusableFolderReason,
  folderProblem,
  inboxDirs,
  folderKey,
  findInvalidInboxes,
  resolveInboxSettings,
};

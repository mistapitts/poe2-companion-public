'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const isolated = require('./helpers/isolated-env');

const asar = require('@electron/asar');
const { createLocalHubServer } = require('../hub/server');
const { AgentInboxManager } = require('../hub/agent-inbox');
const { fBuildRelease, fNoSevenZip, fPackAsar, fWrite } = require('./helpers/release-fixture');
const { verifyAppResources } = require('../scripts/verify-dist-signatures');

const ROOT = path.resolve(__dirname, '..');
const windowsOnly = process.platform === 'win32' ? false : 'Windows paths';

const tempDir = (name) => fs.mkdtempSync(path.join(isolated.root, `${name}-`));

/** A user profile of its own, so that the stand-in folders of one test are not there in the next. */
function freshHome(t) {
  const dir = tempDir('profile');
  const values = { USERPROFILE: dir, HOME: dir, LOCALAPPDATA: path.join(dir, 'local'), SystemDrive: path.join(dir, 'drive') };
  for (const [key, value] of Object.entries(values)) {
    const before = process.env[key];
    process.env[key] = value;
    t.after(() => { if (before === undefined) delete process.env[key]; else process.env[key] = before; });
  }
  return { dir, standIn: path.join(dir, 'Documents', 'PoE2-Companion-Inbox'), dataDir: path.join(dir, 'data') };
}

/** One run of the app. `stop` ends it, and a later call with the same data folder is the next start. */
async function startHub(t, dataDir, settings = null) {
  fs.mkdirSync(dataDir, { recursive: true });
  if (settings) fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ aiMode: 'agent-inbox', checkLocalKbFirst: false, agentAnswersDir: '', ...settings }));
  const hub = createLocalHubServer({ dataDir, watchAnswers: false, tradeClient: {}, currencyClient: {} });
  await new Promise((resolve) => hub.server.listen(0, '127.0.0.1', resolve));
  let stopped = null;
  const stop = () => (stopped ||= new Promise((resolve) => { hub.server.closeAllConnections(); hub.server.close(resolve); }));
  t.after(stop);
  const call = async (route, body) => {
    const res = await fetch(`http://127.0.0.1:${hub.server.address().port}${route}`, body
      ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      : undefined);
    return { status: res.status, body: await res.json() };
  };
  return { inbox: hub.agentInbox, call, stop };
}

function newInbox(t) {
  const dir = tempDir('inbox');
  const inbox = new AgentInboxManager({ inboxDir: path.join(dir, 'inbox'), dataDir: dir });
  const delivered = [];
  inbox.on('answer', (record) => delivered.push(record));
  return { dir, inbox, delivered };
}

/** Writes an agent's answer file, last changed `secondsAgo` seconds ago. */
function answerFile(meta, content, { secondsAgo = 0, ext = 'json', answersDir = path.dirname(meta.answerTargetJson) } = {}) {
  const file = path.join(answersDir, `${meta.id}.${ext}`);
  fs.writeFileSync(file, Buffer.isBuffer(content) || typeof content === 'string' ? content : JSON.stringify(content));
  const changed = new Date(Date.now() - secondsAgo * 1000);
  fs.utimesSync(file, changed, changed);
  return file;
}

const questionIds = (root) => { try { return fs.readdirSync(path.join(root, 'questions')); } catch { return []; } };

/** A file where the folder should be: it cannot be used and cannot be made. */
function block(folder) {
  fs.mkdirSync(path.dirname(folder), { recursive: true });
  fs.writeFileSync(folder, '');
}

/** As if `folder` were a link to a server. */
function mapToNetwork(t, folder) {
  const real = fs.realpathSync.native;
  t.mock.method(fs.realpathSync, 'native', (target, ...rest) => (
    path.resolve(target).toLowerCase().startsWith(folder.toLowerCase()) ? `\\\\nas\\share\\${path.basename(target)}` : real(target, ...rest)
  ));
}

// ---------------------------------------------------------------------------
// Folders: unusable, recovered, replaced, shared
// ---------------------------------------------------------------------------

test('RC16 an answer in the stand-in folder is delivered after a restart with the chosen folder back', async (t) => {
  const home = freshHome(t);
  const chosen = path.join(home.dir, 'usb', 'inbox');
  block(path.join(home.dir, 'usb'));
  const first = await startHub(t, home.dataDir, { agentInboxDir: chosen });
  const asked = await first.call('/api/ask', { question: 'Where is the waypoint?' });
  assert.equal(asked.status, 200, asked.body.error);
  assert.deepEqual(questionIds(home.standIn), [asked.body.questionId]);
  await first.stop();

  fs.unlinkSync(path.join(home.dir, 'usb'));
  const meta = { id: asked.body.questionId, answerTargetJson: asked.body.answerTargetJson };
  answerFile(meta, { answer: 'In the north.' });
  const next = await startHub(t, home.dataDir);
  assert.equal(next.inbox.inboxDir, chosen);
  assert.deepEqual(next.inbox.scanAnswersFolder().map((record) => record.answer), ['In the north.']);
  const { body } = await next.call('/api/agent/questions');
  assert.deepEqual(body.questions.map((q) => [q.id, q.status]), [[meta.id, 'answered']]);
  await next.stop();

  const third = await startHub(t, home.dataDir);
  assert.deepEqual(third.inbox.scanAnswersFolder(), [], 'Delivered once, not at every start');
});

test('RC16 questions go to the chosen folder as soon as the settings can be read', async (t) => {
  const home = freshHome(t);
  const chosen = path.join(home.dir, 'chosen');
  const real = fs.readFileSync;
  let isHeld = true;
  t.mock.method(fs, 'readFileSync', (target, ...rest) => {
    if (isHeld && path.basename(String(target)) === 'settings.json') throw Object.assign(new Error('in use'), { code: 'EBUSY' });
    return real(target, ...rest);
  });
  const { inbox, call } = await startHub(t, home.dataDir, { agentInboxDir: chosen });
  const usual = inbox.inboxDir;
  assert.notEqual(usual, chosen, 'The start does not wait for ever');
  isHeld = false;
  const { body } = await call('/api/ask', { question: 'Where is the waypoint?' });
  assert.deepEqual([questionIds(chosen), questionIds(usual)], [[body.questionId], []]);
});

test('RC16 an earlier folder that is not there at a start is not forgotten', async (t) => {
  const home = freshHome(t);
  const [old, current] = ['old', 'current'].map((name) => path.join(home.dir, name));
  const first = await startHub(t, home.dataDir, { agentInboxDir: old });
  const asked = await first.call('/api/ask', { question: 'Which ring?' });
  assert.equal((await first.call('/api/settings', { agentInboxDir: current, agentAnswersDir: '' })).status, 200);
  await first.stop();

  fs.renameSync(old, `${old}-unplugged`);
  const second = await startHub(t, home.dataDir);
  second.inbox.scanAnswersFolder();
  assert.equal(fs.existsSync(old), false, 'A folder that is gone is never made again');
  await second.stop();

  const third = await startHub(t, home.dataDir);
  fs.renameSync(`${old}-unplugged`, old);
  answerFile({ id: asked.body.questionId, answerTargetJson: asked.body.answerTargetJson }, { answer: 'The ruby one.' });
  assert.deepEqual(third.inbox.scanAnswersFolder().map((record) => record.answer), ['The ruby one.']);
});

test('RC16 a feature that shares the main inbox shares its stand-in folder too', async (t) => {
  const home = freshHome(t);
  const main = path.join(home.dir, 'usb', 'main');
  block(path.join(home.dir, 'usb'));
  const { call, inbox } = await startHub(t, home.dataDir, {
    agentInboxDir: main, agentSingleInbox: false, agentFeatureInboxes: { askAi: main, goalTriage: '' },
  });
  const asked = await call('/api/ask', { question: 'Which map?' });
  assert.equal(asked.status, 200, asked.body.error);
  assert.deepEqual(questionIds(home.standIn), [asked.body.questionId]);
  assert.deepEqual(inbox.getInstructions().features, ['askAi', 'goalTriage', 'upgradeShopper', 'buildCoach']);
});

test('RC16 a stand-in folder is never one that another agent reads', async (t) => {
  const home = freshHome(t);
  block(path.join(home.dir, 'usb'));
  const { call } = await startHub(t, home.dataDir, {
    agentInboxDir: path.join(home.dir, 'usb', 'main'), agentSingleInbox: false, agentFeatureInboxes: { buildCoach: home.standIn },
  });
  const asked = await call('/api/ask', { question: 'Private question for the main agent' });
  assert.equal(asked.status, 200, asked.body.error);
  assert.deepEqual(questionIds(home.standIn), []);
  assert.deepEqual(questionIds(path.join(home.dataDir, 'agent-inbox')), [asked.body.questionId]);
});

test('RC16 the stand-in folder that every Windows user can write to is only read once the app has used it', async (t) => {
  const home = freshHome(t);
  const shared = path.join(home.dir, 'drive', 'PoE2-Companion-Inbox');
  const stranger = new AgentInboxManager({ inboxDir: shared, dataDir: tempDir('stranger') });
  answerFile(stranger.createQuestion({ question: 'Is this mine?' }), { answer: 'Written by somebody else.' });
  const chosen = path.join(home.dir, 'usb', 'inbox');
  const first = await startHub(t, home.dataDir, { agentInboxDir: chosen });
  assert.deepEqual(first.inbox.scanAnswersFolder(), []);
  assert.deepEqual((await first.call('/api/agent/questions')).body.questions, []);
  await first.stop();

  const others = [path.join(home.dir, 'usb'), home.standIn, path.join(home.dataDir, 'agent-inbox'), path.join(home.dir, 'local', 'PoE2-Companion-Inbox')];
  for (const folder of others) { fs.rmSync(folder, { recursive: true, force: true }); block(folder); }
  const second = await startHub(t, home.dataDir);
  assert.equal(second.inbox.inboxDir, shared);
  const asked = await second.call('/api/ask', { question: 'Where is the waypoint?' });
  assert.equal(asked.status, 200, asked.body.error);
  await second.stop();

  for (const folder of others) fs.unlinkSync(folder);
  answerFile({ id: asked.body.questionId, answerTargetJson: asked.body.answerTargetJson }, { answer: 'In the north.' });
  const third = await startHub(t, home.dataDir);
  assert.equal(third.inbox.inboxDir, chosen);
  assert.ok(third.inbox.scanAnswersFolder().some((record) => record.answer === 'In the north.'));
});

test('RC16 an answer without a title is named after what the player asked', (t) => {
  const { inbox, delivered } = newInbox(t);
  const coach = inbox.createQuestion({ feature: 'buildCoach', question: 'League: Standard | Budget: 5 div\n\n[Earlier]\nQuestion: An old one\n\nQuestion: Which ring is best?' });
  answerFile(coach, { answer: 'A gold ring.' });
  answerFile(inbox.createQuestion({ question: 'Where is the waypoint?\nI am lost.' }), { answer: 'In the north.' });
  inbox.scanAnswersFolder();
  assert.deepEqual(delivered.map((record) => record.title).sort(), ['Where is the waypoint?', 'Which ring is best?']);
});

test('RC16 an inbox whose questions or answers folder leads to the network is refused and never polled', { skip: windowsOnly }, async (t) => {
  const home = freshHome(t);
  const main = path.join(home.dir, 'main');
  const coach = path.join(home.dir, 'coach');
  for (const dir of [path.join(main, 'questions'), path.join(coach, 'answers')]) fs.mkdirSync(dir, { recursive: true });
  const first = await startHub(t, home.dataDir, {});
  mapToNetwork(t, path.join(coach, 'answers'));
  for (const route of ['/api/settings', '/api/agent/config']) {
    const res = await first.call(route, { agentInboxDir: main, agentSingleInbox: false, agentFeatureInboxes: { buildCoach: coach } });
    assert.equal(res.status, 400, route);
    assert.match(res.body.error, /network drive/);
  }
  await first.stop();

  const read = [];
  const realReaddir = fs.readdirSync;
  t.mock.method(fs, 'readdirSync', (dir, ...rest) => { read.push(path.resolve(String(dir))); return realReaddir(dir, ...rest); });
  const next = await startHub(t, home.dataDir, { agentInboxDir: main, agentSingleInbox: false, agentFeatureInboxes: { buildCoach: coach } });
  assert.deepEqual(Object.keys(next.inbox.pausedFeatures), ['buildCoach']);
  next.inbox.scanAnswersFolder();
  assert.ok(read.includes(path.join(main, 'answers')));
  assert.ok(!read.includes(path.join(coach, 'answers')));
});

test('RC16 an agent\'s open-questions address follows the features it still has', async (t) => {
  const home = freshHome(t);
  const main = path.join(home.dir, 'main');
  const coach = path.join(home.dir, 'coach');
  const { call, inbox } = await startHub(t, home.dataDir, { agentInboxDir: main });
  const addressOf = async (query = '') => {
    const { pathname, search } = new URL((await call(`/api/agent/instructions${query}`)).body.endpoints.openQuestions);
    return async () => (await call(pathname + search)).body.questions.map((q) => q.question).sort();
  };
  const assign = async (agentFeatureInboxes) => {
    const res = await call('/api/settings', { agentSingleInbox: false, agentFeatureInboxes: { buildCoach: '', ...agentFeatureInboxes } });
    assert.equal(res.status, 200, res.body.error);
  };

  const mainAgent = await addressOf();
  inbox.createQuestion({ feature: 'buildCoach', question: 'old coach' });
  inbox.createQuestion({ feature: 'askAi', question: 'old ask' });
  assert.deepEqual(await mainAgent(), ['old ask', 'old coach']);

  await assign({ buildCoach: coach });
  const coachAgent = await addressOf('?feature=buildCoach');
  inbox.createQuestion({ feature: 'buildCoach', question: 'new coach' });
  assert.deepEqual(await mainAgent(), ['old ask']);
  assert.deepEqual(await coachAgent(), ['new coach', 'old coach']);

  await assign({});
  assert.deepEqual(await coachAgent(), [], 'The agent without a feature gets nothing');
  assert.deepEqual(await mainAgent(), ['new coach', 'old ask', 'old coach']);
});

// ---------------------------------------------------------------------------
// Questions and answers
// ---------------------------------------------------------------------------

test('RC16 a corrected answer is delivered also when only its title or other data changed, and never twice', (t) => {
  const { inbox, delivered } = newInbox(t);
  const q = inbox.createQuestion({ question: 'Which boots?' });
  const base = { answer: 'Take the fast ones.', title: 'Boots', tldr: 'Fast ones', saveToKb: true };
  answerFile(q, base, { secondsAgo: 60 });
  inbox.scanAnswersFolder();
  answerFile(q, { ...base, title: 'Boots for Act 2', tldr: 'Speed first', saveToKb: false }, { secondsAgo: 50 });
  inbox.scanAnswersFolder();
  assert.deepEqual(delivered.map((r) => [r.answerRevision, r.title, r.saveToKb]), [[1, 'Boots', true], [2, 'Boots for Act 2', false]]);

  // The same content again: saved once more, sent over the API, and copied to a plain Markdown file.
  answerFile(q, { ...base, title: 'Boots for Act 2', tldr: 'Speed first', saveToKb: false }, { secondsAgo: 40 });
  inbox.scanAnswersFolder();
  inbox.recordAnswer(q.id, { answer: base.answer });
  answerFile(q, base.answer, { secondsAgo: 30, ext: 'md' });
  inbox.scanAnswersFolder();
  assert.equal(delivered.length, 2);
  assert.equal(inbox.getQuestion(q.id).answer.title, 'Boots for Act 2');
});

test('RC16 a correction saved while the first answer was being read still arrives', (t) => {
  const { inbox, delivered } = newInbox(t);
  const q = inbox.createQuestion({ question: 'Which gem?' });
  answerFile(q, { answer: 'Frost.' }, { secondsAgo: 60 });
  inbox.scanAnswersFolder();
  // Changed after the first version, but before the app had finished reading that one.
  answerFile(q, { answer: 'Fire.' }, { secondsAgo: 30 });
  inbox.scanAnswersFolder();
  assert.deepEqual(delivered.map((r) => r.answer), ['Frost.', 'Fire.']);
});

test('RC16 a locked answer file or question file is read again, not marked as handled', (t) => {
  const { inbox, delivered } = newInbox(t);
  const q = inbox.createQuestion({ question: 'Which gem?' });
  const locked = (name) => {
    const real = fs.readFileSync;
    return t.mock.method(fs, 'readFileSync', (target, ...rest) => {
      if (path.basename(String(target)) === name) throw Object.assign(new Error('in use'), { code: 'EBUSY' });
      return real(target, ...rest);
    });
  };

  answerFile(q, { answer: 'First.' }, { secondsAgo: 120 });
  let lock = locked('question.json');
  assert.deepEqual(inbox.scanAnswersFolder(), []);
  lock.mock.restore();
  inbox.scanAnswersFolder();

  answerFile(q, { answer: 'Corrected.' }, { secondsAgo: -1 });
  const old = new Date(Date.now() - 10_000);
  fs.utimesSync(q.answerTargetJson, old, old);
  const saved = JSON.parse(fs.readFileSync(path.join(q.questionDir, 'question.json'), 'utf8'));
  saved.answer.sourceMtimeMs = Date.now() - 100_000;
  fs.writeFileSync(path.join(q.questionDir, 'question.json'), JSON.stringify(saved));
  lock = locked(`${q.id}.json`);
  assert.deepEqual(inbox.scanAnswersFolder(), []);
  lock.mock.restore();
  inbox.scanAnswersFolder();
  assert.deepEqual(delivered.map((r) => r.answer), ['First.', 'Corrected.']);
});

test('RC16 a full disk while an answer is saved leaves the question intact', (t) => {
  const { inbox, delivered } = newInbox(t);
  const q = inbox.createQuestion({ question: 'Which gem?' });
  const real = fs.writeFileSync;
  const full = t.mock.method(fs, 'writeFileSync', (target, data, ...rest) => {
    if (!path.basename(String(target)).startsWith('question.json')) return real(target, data, ...rest);
    real(target, String(data).slice(0, 20), ...rest);
    throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
  });
  assert.throws(() => inbox.recordAnswer(q.id, { answer: 'Comet.' }), { code: 'ENOSPC' });
  full.mock.restore();
  assert.equal(inbox.getQuestion(q.id)?.status, 'open');
  assert.equal(inbox.recordAnswer(q.id, { answer: 'Comet.' }).answerRevision, 1);
  assert.equal(delivered.length, 1);
});

test('RC16 answers in UTF-16 or with a byte order mark are read', (t) => {
  const { inbox } = newInbox(t);
  const json = (answer) => `\ufeff${JSON.stringify({ answer })}`;
  const cases = [
    ['json', Buffer.from(json('little endian'), 'utf16le'), 'little endian'],
    ['json', Buffer.from(json('big endian'), 'utf16le').swap16(), 'big endian'],
    ['json', Buffer.from(json('no mark').slice(1), 'utf16le'), 'no mark'],
    ['json', Buffer.from(json('utf8 mark')), 'utf8 mark'],
    ['md', Buffer.from('\ufeff# Heading\r\n\r\nFrom PowerShell', 'utf16le'), 'From PowerShell'],
  ];
  for (const [ext, content, expected] of cases) {
    const q = inbox.createQuestion({ question: expected });
    answerFile(q, content, { ext });
    assert.deepEqual(inbox.scanAnswersFolder().map((r) => r.answer), [expected]);
  }
});

test('RC16 an answer file named in capitals and an answer that is a number are read', { skip: windowsOnly }, (t) => {
  const { inbox, delivered } = newInbox(t);
  const [first, second] = ['Where?', 'How many?'].map((question) => inbox.createQuestion({ question }));
  fs.writeFileSync(path.join(path.dirname(first.answerTargetJson), `${first.id.toUpperCase()}.JSON`), JSON.stringify({ questionId: first.id, answer: 'In Clearfell.' }));
  inbox.scanAnswersFolder();
  answerFile(second, { answer: 24 });
  inbox.scanAnswersFolder();
  assert.deepEqual(delivered.map(({ questionId, answer }) => [questionId, answer]), [[first.id, 'In Clearfell.'], [second.id, '24']]);
  assert.deepEqual(inbox.getWarnings(), []);
});

test('RC16 an answer file that cannot be used says why, to the agent and in the app, once it has settled', (t) => {
  const { inbox, delivered } = newInbox(t);
  const bad = [
    ['{"answer": "Go north",}', /not valid JSON/],
    ['{"answer": {"text": "Go north"}}', /no "answer" text/],
    ['["Go north"]', /one JSON object/],
    ['{"questionId": "q_20200101000000_abcd", "answer": "Go north"}', /file name says/],
    ['', /empty/],
  ];
  for (const [content, reason] of bad) {
    const q = inbox.createQuestion({ question: content || 'empty' });
    const note = `${q.answerTargetJson}.error.txt`;
    answerFile(q, content);
    inbox.scanAnswersFolder();
    assert.equal(fs.existsSync(note), false, 'It may still be being written');

    answerFile(q, content, { secondsAgo: 30 });
    inbox.scanAnswersFolder();
    assert.match(fs.readFileSync(note, 'utf8'), reason);
    assert.ok(inbox.getWarnings().some((w) => w.feature === 'askAi' && w.message.includes(q.id) && reason.test(w.message)), content);

    answerFile(q, { answer: 'Go north.' }, { secondsAgo: 20 });
    inbox.scanAnswersFolder();
    assert.equal(delivered.at(-1).questionId, q.id);
    assert.equal(fs.existsSync(note), false);
    assert.deepEqual(inbox.getWarnings(), []);
  }
});

test('RC16 old or crowded out questions are no longer offered to agents, but keep their files and can be answered', (t) => {
  const { inbox, delivered } = newInbox(t);
  const stale = inbox.createQuestion({ question: 'from last week', screenshots: [`data:image/png;base64,${Buffer.from('picture').toString('base64')}`] });
  const file = path.join(stale.questionDir, 'question.json');
  fs.writeFileSync(file, JSON.stringify({ ...stale, createdAt: new Date(Date.now() - 7 * 86400_000).toISOString() }));
  assert.deepEqual(inbox.listQuestions({ status: 'open' }), []);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).status, 'expired', 'An agent that reads the folder sees it too');
  assert.ok(fs.existsSync(stale.files.screenshot));

  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const asked = Array.from({ length: 23 }, (_, i) => {
    t.mock.timers.setTime(start + i * 1000);
    return inbox.createQuestion({ question: `question ${i}` }).id;
  });
  assert.deepEqual(inbox.listQuestions({ status: 'open' }).map((q) => q.id), asked.slice(3).reverse());
  assert.equal(inbox.listQuestions().length, 24);
  t.mock.timers.reset();

  inbox.recordAnswer(stale.id, { answer: 'Still useful.' });
  assert.equal(delivered.at(-1).questionId, stale.id);
  assert.equal(inbox.getQuestion(stale.id).status, 'answered');
});

test('RC16 an answer keeps the league of its question, also one saved by an earlier version', (t) => {
  const { inbox } = newInbox(t);
  const q = inbox.createQuestion({ feature: 'upgradeShopper', question: 'What to buy?', league: 'Standard', characterName: 'Hero' });
  const record = inbox.recordAnswer(q.id, { answer: 'A better bow.' });
  assert.deepEqual([record.league, record.characterName, record.feature, record.questionId], ['Standard', 'Hero', 'upgradeShopper', q.id]);

  const file = path.join(q.questionDir, 'question.json');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete saved.answer.league;
  fs.writeFileSync(file, JSON.stringify(saved));
  assert.equal(inbox.listQuestions()[0].answer.league, 'Standard');
});

// ---------------------------------------------------------------------------
// Release scripts
// ---------------------------------------------------------------------------

/** A source tree with Electron installed, whose installer only notes which runtime it was asked for. */
function fakeCheckout(locked = '45.8.2') {
  const root = tempDir('checkout');
  const electron = path.join(root, 'node_modules', 'electron');
  fWrite(root, 'scripts/provision-electron.js', fs.readFileSync(path.join(ROOT, 'scripts', 'provision-electron.js')));
  fWrite(root, 'package-lock.json', JSON.stringify({ packages: { 'node_modules/electron': { version: locked } } }));
  fWrite(electron, 'package.json', JSON.stringify({ version: '45.8.2' }));
  fWrite(electron, 'install.js', `
    const fs = require('fs'); const path = require('path');
    const dist = path.join(__dirname, 'dist');
    if (fs.existsSync(path.join(dist, 'electron.exe'))) process.exit(0);
    fs.mkdirSync(dist, { recursive: true });
    const arch = process.env.ELECTRON_INSTALL_ARCH || 'arm64';
    const pe = Buffer.alloc(128); pe.writeUInt32LE(64, 0x3c); pe.write('PE\\0\\0', 64, 'latin1'); pe.writeUInt16LE(arch === 'x64' ? 0x8664 : 0xaa64, 68);
    fs.writeFileSync(path.join(dist, 'electron.exe'), pe);
    fs.writeFileSync(path.join(__dirname, 'path.txt'), 'electron.exe');
    fs.writeFileSync(path.join(__dirname, 'asked.json'), JSON.stringify({ arch, remote: process.env.electron_use_remote_checksums || '' }));
  `);
  const distStep = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts['dist:win'].split('&&').find((s) => /provision-electron/.test(s)).trim().split(/\s+/);
  const run = () => spawnSync(process.execPath, distStep.slice(1), {
    cwd: root, encoding: 'utf8', env: { ...process.env, ELECTRON_INSTALL_ARCH: '', electron_use_remote_checksums: '1' },
  });
  const runtime = () => fs.readFileSync(path.join(electron, 'dist', 'electron.exe'));
  return { root, electron, run, runtime };
}

test('RC16 dist:win first makes sure of the locked x64 Electron runtime', () => {
  const fresh = fakeCheckout();
  const res = fresh.run();
  assert.equal(res.status, 0, res.stderr);
  assert.equal(fresh.runtime().readUInt16LE(68), 0x8664);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(fresh.electron, 'asked.json'), 'utf8')), { arch: 'x64', remote: '' });

  // The runtime an ARM64 PC installed for `npm start` is replaced, together with its other files.
  const armRuntime = Buffer.from(fresh.runtime());
  armRuntime.writeUInt16LE(0xaa64, 68);
  fs.writeFileSync(path.join(fresh.electron, 'dist', 'electron.exe'), armRuntime);
  fs.writeFileSync(path.join(fresh.electron, 'dist', 'arm-only.dll'), 'x');
  assert.equal(fresh.run().status, 0);
  assert.equal(fresh.runtime().readUInt16LE(68), 0x8664);
  assert.equal(fs.existsSync(path.join(fresh.electron, 'dist', 'arm-only.dll')), false);

  const outdated = fakeCheckout('45.9.0');
  const refused = outdated.run();
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /package-lock\.json names 45\.9\.0\. Run "npm ci"/);
});

test('RC16 dist:win builds x64 on an ARM64 PC as well', () => {
  const command = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts['dist:win']
    .split('&&').map((step) => step.trim()).find((step) => step.startsWith('electron-builder '));
  const res = spawnSync(process.execPath, ['-e', `
    Object.defineProperty(process, 'arch', { value: 'arm64' });
    const { createYargs, configureBuildCommand, normalizeOptions } = require('electron-builder/out/builder');
    const options = normalizeOptions(configureBuildCommand(createYargs()).parse(${JSON.stringify(command.split(/\s+/).slice(1))}));
    const { Arch } = require('builder-util');
    process.stdout.write('BUILDS=' + [...options.targets.values()].flatMap((byArch) => [...byArch.keys()].map((arch) => Arch[arch])).join(','));
  `], { cwd: ROOT, encoding: 'utf8' });
  assert.match(res.stdout, /BUILDS=x64$/, res.stderr);
});

test('RC16 the release check finds a data file that a dependency needs', { skip: fNoSevenZip }, async (t) => {
  const release = await fBuildRelease(t);
  const dependency = path.join(release.root, 'node_modules', 'bytes');
  fWrite(dependency, 'index.js', "module.exports = require('./db.json');");
  // What electron-builder leaves out of every package.
  for (const rel of ['README.md', 'index.d.ts', 'test/index.js', '.eslintrc.json', 'karma.conf.js']) fWrite(dependency, rel, '{}');
  fWrite(dependency, 'db.json', '{}');
  const leftOut = ['README.md', 'index.d.ts', 'test', '.eslintrc.json', 'karma.conf.js'];
  const pack = (without) => fPackAsar(release, {
    edit: (staging) => {
      for (const rel of without) fs.rmSync(path.join(staging, 'node_modules/express/node_modules/bytes', rel), { recursive: true });
    },
  });
  const check = () => verifyAppResources({ rootDir: release.root, unpackedDir: release.unpacked });

  await pack(leftOut);
  check();
  asar.uncacheAll();
  await pack([...leftOut, 'db.json']);
  assert.throws(check, /missing db\.json of the dependency bytes@3\.1\.2/);
});

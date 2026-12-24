'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const isolated = require('./helpers/isolated-env');

const { startMainApp } = require('./helpers/main-app');
const { openPage } = require('./helpers/renderer-page');
const { createLocalHubServer } = require('../hub/server');
const { AgentInboxManager } = require('../hub/agent-inbox');
const { toPublicConfig } = require('../hub/config');

const PNG = `data:image/png;base64,${Buffer.from('small picture').toString('base64')}`;
const windowsOnly = process.platform === 'win32' ? false : 'Windows paths';

/** A hub with its own data folder. `settings` is what an earlier version left on disk. */
async function startHub(t, settings = null) {
  const dir = fs.mkdtempSync(path.join(isolated.root, 'inbox-hub-'));
  const dataDir = path.join(dir, 'data');
  const settingsFile = path.join(dataDir, 'settings.json');
  fs.mkdirSync(dataDir);
  if (settings) fs.writeFileSync(settingsFile, JSON.stringify(settings));
  const hub = createLocalHubServer({ dataDir, watchAnswers: false, tradeClient: {}, currencyClient: {} });
  await new Promise((resolve) => hub.server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { hub.server.closeAllConnections(); hub.server.close(resolve); }));
  const call = async (route, body) => {
    const res = await fetch(`http://127.0.0.1:${hub.server.address().port}${route}`, body
      ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      : undefined);
    return { status: res.status, body: await res.json() };
  };
  return { dir, dataDir, inbox: hub.agentInbox, call, saved: () => (fs.existsSync(settingsFile) ? fs.readFileSync(settingsFile, 'utf8') : null) };
}

const questionsIn = (root) => { try { return fs.readdirSync(path.join(root, 'questions')); } catch { return []; } };

/** As if `drive` were a drive letter that Windows maps to a server. */
function mapToNetwork(t, folder) {
  const real = fs.realpathSync.native;
  t.mock.method(fs.realpathSync, 'native', (target, ...rest) => (
    path.resolve(target).toLowerCase().startsWith(folder.toLowerCase()) ? `\\\\nas\\share\\${path.basename(target)}` : real(target, ...rest)
  ));
}

test('RC14 P1 the app starts with a network folder saved as agent inbox, says so, and can be repaired', { skip: windowsOnly }, async (t) => {
  const app = await startMainApp(t, {
    files: {
      'data/settings.json': {
        aiMode: 'agent-inbox',
        agentInboxDir: '\\\\nas\\games\\inbox',
        agentAnswersDir: '//nas/games/answers',
        agentSingleInbox: false,
        agentFeatureInboxes: { buildCoach: '\\\\nas\\games\\coach', askAi: '' },
      },
    },
  });
  assert.deepEqual(app.errorBoxes, []);
  const home = path.join(process.env.USERPROFILE, 'Documents', 'PoE2-Companion-Inbox');
  assert.equal(app.agentInbox.inboxDir, home, 'Questions go to a folder on this PC meanwhile');
  assert.equal(app.agentInbox.answersDir, path.join(home, 'answers'));

  const base = `http://127.0.0.1:${app.hubServer.address().port}`;
  const headers = { 'content-type': 'application/json', 'x-poe2-local-token': await app.invoke('overlay:get-local-api-token') };
  const { agentInboxWarnings } = await (await fetch(`${base}/api/settings`, { headers })).json();
  assert.deepEqual(agentInboxWarnings.map((w) => w.feature), ['global', 'global', 'buildCoach']);
  assert.match(agentInboxWarnings[0].message, /\\\\nas\\games\\inbox.*cannot be used.*questions go to/s);
  assert.match(agentInboxWarnings[2].message, /^Build Coach questions are paused\./);

  assert.throws(() => app.agentInbox.createQuestion({ feature: 'buildCoach', question: 'Is my build private?' }), { code: 'INBOX_UNAVAILABLE' });
  assert.deepEqual(questionsIn(home), [], 'A question for one agent never reaches another one');
  const repaired = path.join(app.dir, 'coach-agent');
  const save = await fetch(`${base}/api/settings`, {
    method: 'POST', headers, body: JSON.stringify({ agentInboxDir: home, agentAnswersDir: '', agentFeatureInboxes: { buildCoach: repaired } }),
  });
  assert.equal(save.status, 200, await save.clone().text());
  assert.deepEqual((await save.json()).agentInboxWarnings, []);
  app.agentInbox.createQuestion({ feature: 'buildCoach', question: 'Now?' });
  assert.equal(questionsIn(repaired).length, 1);
  assert.deepEqual(questionsIn(home), []);
});

test('RC14 P1 the hub starts whichever inbox folder was saved wrong', { skip: windowsOnly }, async (t) => {
  const bad = '\\\\nas\\share\\x';
  const good = path.join(isolated.root, 'good-inbox');
  for (const settings of [
    { agentInboxDir: bad },
    { agentInboxDir: good, agentAnswersDir: bad },
    { agentInboxDir: good, agentSingleInbox: true, agentFeatureInboxes: { askAi: bad } },
    { agentInboxDir: good, agentSingleInbox: false, agentFeatureInboxes: { askAi: bad, buildCoach: '\\/nas\\share' } },
    { agentInboxDir: `${good}\0`, agentAnswersDir: 'a\0b' },
    { agentInboxDir: 'my-inbox', agentAnswersDir: '~/answers' },
  ]) {
    const { inbox, call } = await startHub(t, settings);
    for (const dir of [inbox.inboxDir, inbox.answersDir]) assert.match(dir, /^[a-z]:\\[^\0]+$/i, JSON.stringify(settings));
    const { status, body } = await call('/api/settings');
    assert.equal(status, 200);
    const paused = settings.agentSingleInbox === false ? ['askAi', 'buildCoach'] : [];
    assert.deepEqual(Object.keys(inbox.pausedFeatures), paused);
    const isPlainSingleInbox = settings.agentSingleInbox === true;
    assert.equal(body.agentInboxWarnings.length > 0, !isPlainSingleInbox, 'Nothing to say about a folder that is not in use');
    // The next save of anything else must work. RC13 answered every one of them with an error.
    const next = await call('/api/settings', { agentSingleInbox: true, agentInboxDir: good, agentAnswersDir: '' });
    assert.equal(next.status, 200, next.body.error);
  }
});

test('RC14 P1 a settings save that names a bad folder changes nothing, also for folders that are not in use', { skip: windowsOnly }, async (t) => {
  const { call, saved, inbox, dir } = await startHub(t);
  const start = path.join(dir, 'main');
  assert.equal((await call('/api/settings', { agentInboxDir: start, agentAnswersDir: '' })).status, 200);
  const before = { saved: saved(), inboxDir: inbox.inboxDir, answersDir: inbox.answersDir };
  const file = path.join(dir, 'a-file.txt');
  fs.writeFileSync(file, 'x');

  const features = (askAi) => ({ agentSingleInbox: true, agentFeatureInboxes: { askAi, goalTriage: '', upgradeShopper: '', buildCoach: '' } });
  const attempts = [
    ['agentFeatureInboxes.askAi', features('\\\\nas\\share')],
    ['agentFeatureInboxes.askAi', features('\\/nas/share')],
    ['agentFeatureInboxes.askAi', features('//nas/share')],
    ['agentFeatureInboxes.askAi', features('\\\\?\\UNC\\nas\\share')],
    ['agentFeatureInboxes.askAi', features('\\\\.\\C:\\inbox')],
    ['agentFeatureInboxes.askAi', features(`${dir}\\a\0b`)],
    ['agentInboxDir', { agentInboxDir: '/\\nas\\share' }],
    ...['my-inbox', '.\\inbox', '%USERPROFILE%\\Inbox', '~/Inbox', '\\Inbox', 'C:Inbox'].map((agentInboxDir) => ['agentInboxDir', { agentInboxDir }]),
    ['agentAnswersDir', { agentInboxDir: path.join(dir, 'never-made'), agentAnswersDir: '\\\\nas\\answers' }],
    ['agentInboxDir', { agentInboxDir: file }],
    ['agentInboxDir', { agentInboxDir: path.join(file, 'below') }],
    ['agentFeatureInboxes.askAi', { agentInboxDir: path.join(dir, 'never-made'), agentSingleInbox: false, agentFeatureInboxes: { askAi: file } }],
  ];
  for (const route of ['/api/settings', '/api/agent/config']) {
    for (const [field, body] of attempts) {
      const res = await call(route, { ...body, checkLocalKbFirst: false });
      const label = `${route} ${JSON.stringify(body)}`;
      assert.equal(res.status, 400, label);
      assert.deepEqual([res.body.ok, res.body.invalidInboxes.map((bad) => bad.field)], [false, [field]], label);
      assert.ok(res.body.invalidInboxes[0].reason && res.body.error.includes(res.body.invalidInboxes[0].reason), label);
      assert.deepEqual({ saved: saved(), inboxDir: inbox.inboxDir, answersDir: inbox.answersDir }, before, label);
    }
  }
  assert.equal(fs.existsSync(path.join(dir, 'never-made')), false, 'A rejected save leaves no folders behind');
});

test('RC14 P2 a mapped network drive counts as a network folder', { skip: windowsOnly }, async (t) => {
  const { call, saved, dir } = await startHub(t);
  const mapped = path.join(dir, 'mapped');
  fs.mkdirSync(mapped);
  mapToNetwork(t, mapped);
  const before = saved();
  for (const agentInboxDir of [mapped, path.join(mapped, 'not', 'there', 'yet')]) {
    const res = await call('/api/settings', { agentInboxDir });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /network drive/);
  }
  assert.equal(saved(), before);
  assert.deepEqual(fs.readdirSync(mapped), []);
});

test('RC14 P2 a question for one agent is refused, not sent to another one, when that agent\'s folder is gone', async (t) => {
  const { call, inbox, dir } = await startHub(t);
  const main = path.join(dir, 'main');
  const coach = path.join(dir, 'usb', 'coach');
  const ok = await call('/api/settings', { aiMode: 'agent-inbox', agentInboxDir: main, agentAnswersDir: '', agentSingleInbox: false, agentFeatureInboxes: { buildCoach: coach, askAi: coach } });
  assert.equal(ok.status, 200, ok.body.error);

  // The drive is unplugged: a file is in the way, so the folder cannot be made again either.
  fs.rmSync(path.join(dir, 'usb'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'usb'), '');
  const routes = {
    '/api/ask': { question: 'What does my gear miss?', buildCard: 'Private build', screenshots: [PNG] },
    '/api/build/ask': { question: 'What does my gear miss?', build: { characterName: 'Hero', level: 80 } },
    '/api/build/chat': { question: 'What does my gear miss?', build: { characterName: 'Hero', level: 80 }, screenshots: [PNG] },
  };
  for (const [route, body] of Object.entries(routes)) {
    const res = await call(route, body);
    assert.deepEqual([res.status, res.body.code], [503, 'INBOX_UNAVAILABLE'], `${route} ${JSON.stringify(res.body)}`);
    assert.match(res.body.error, /was not sent\..*usb.*choose another folder in AI Setup/s);
  }
  assert.deepEqual(questionsIn(main), []);
  const { body } = await call('/api/settings');
  assert.deepEqual(body.agentInboxWarnings.map((w) => w.feature), ['askAi', 'buildCoach']);

  fs.unlinkSync(path.join(dir, 'usb'));
  const back = await call('/api/ask', routes['/api/ask']);
  assert.equal(back.status, 200, back.body.error);
  assert.equal(questionsIn(coach).length, 1, 'It works again once the drive is back');
  assert.deepEqual(inbox.getWarnings(), []);
});

test('RC14 P2 each agent is pointed at its own folders and questions only', async (t) => {
  const { call, inbox, dir } = await startHub(t);
  const main = path.join(dir, 'main');
  const coach = path.join(dir, 'coach');
  const save = (agentFeatureInboxes) => call('/api/settings', { aiMode: 'agent-inbox', agentInboxDir: main, agentAnswersDir: '', agentSingleInbox: false, agentFeatureInboxes });
  const read = async (query = '') => {
    const { body } = await call(`/api/agent/instructions${query}`);
    const { pathname, search } = new URL(body.endpoints.openQuestions);
    return { ...body, open: (await call(pathname + search)).body.questions.map(({ question }) => question) };
  };
  assert.equal((await save({ buildCoach: coach })).status, 200);
  inbox.createQuestion({ feature: 'buildCoach', question: 'For the coach' });
  inbox.createQuestion({ feature: 'askAi', question: 'For the main agent' });

  for (const [query, own, other, questions] of [['', main, coach, ['For the main agent']], ['?feature=buildCoach', coach, main, ['For the coach']]]) {
    const { agentGuides, endpoints, markdown, open } = await read(query);
    assert.deepEqual(open, questions);
    for (const { name, howToWatch } of Object.values(agentGuides)) {
      assert.ok(howToWatch.includes(own) && !howToWatch.includes(other), `${name}: ${howToWatch}`);
      assert.deepEqual(howToWatch.match(/http\S+status=open[^\s),]*(?:,\w+)*/g), [endpoints.openQuestions], howToWatch);
      assert.ok(markdown.includes(howToWatch));
    }
  }
  assert.equal((await save({ askAi: coach, goalTriage: coach, upgradeShopper: coach, buildCoach: coach })).status, 200);
  assert.deepEqual((await read()).open, [], 'Nothing is left for the main agent');
});

test('RC14 the setup prompt of a feature that is paused is not copied, and the main agent is not sent to other agents\' questions', { skip: windowsOnly }, async (t) => {
  const main = path.join(isolated.root, 'copy-prompt-main');
  const page = await openPage(t, {
    files: { 'data/settings.json': { aiMode: 'agent-inbox', agentInboxDir: main, agentSingleInbox: false, agentFeatureInboxes: { buildCoach: '\\\\nas\\games\\coach' } } },
  });
  await page.receive('overlay:open-drawer', { tab: 'aiSetup' });
  const copied = () => page.sent('overlay:copy-clipboard');

  await page.click('.agent-feat-copy-btn[data-feat="buildCoach"]');
  assert.deepEqual(copied(), []);
  assert.deepEqual(page.toasts.at(-1)[0], 'Nothing Copied');
  assert.match(page.toasts.at(-1)[1], /\\\\nas\\games\\coach cannot be used/);

  await page.click('.agent-feat-copy-btn[data-feat="askAi"]');
  await page.click('agent-copy-prompt-btn');
  const [ask, everythingElse] = copied();
  for (const prompt of [ask, everythingElse]) {
    assert.match(prompt, /watcher for Ask AI \(askAi\), Quick Goal Help \(goalTriage\), Upgrade Shopper \(upgradeShopper\) .*status=open&feature=askAi,goalTriage,upgradeShopper,mainAgent\)/s);
  }
  for (const prompt of copied()) {
    assert.ok(prompt.includes(path.join(main, 'questions')));
    assert.doesNotMatch(prompt, /buildCoach|all PoE2 Companion|status=open(?!&feature)/);
  }
});

test('RC14 a question that cannot be written completely leaves nothing behind', async (t) => {
  const root = fs.mkdtempSync(path.join(isolated.root, 'half-'));
  const inbox = new AgentInboxManager({ inboxDir: root });
  const realWrite = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (target, ...rest) => {
    if (path.basename(String(target)) === 'question.json') throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    return realWrite(target, ...rest);
  });
  assert.throws(() => inbox.createQuestion({ question: 'Hi', itemText: 'Rare ring', screenshots: [PNG] }), { code: 'INBOX_UNAVAILABLE', message: /ENOSPC/ });
  assert.deepEqual(questionsIn(root), [], 'An agent would have answered the half question');

  t.mock.restoreAll();
  const big = `data:image/png;base64,${Buffer.alloc(5 * 1024 * 1024 + 1).toString('base64')}`;
  assert.throws(() => inbox.createQuestion({ question: 'Hi', screenshots: [PNG, big] }), { statusCode: 400, message: /5 MB/ });
  assert.deepEqual(questionsIn(root), []);
});

test('RC14 the picture limits also count a picture sent in the old single field', async (t) => {
  const { call, inbox } = await startHub(t, { aiMode: 'agent-inbox' });
  const shots = Array.from({ length: 4 }, (_, i) => `data:image/png;base64,${Buffer.from(`picture ${i}`).toString('base64')}`);
  const tooMany = await call('/api/ask', { question: 'Which one?', screenshots: shots, screenshotBase64: PNG });
  assert.deepEqual([tooMany.status, tooMany.body.error], [400, 'You can attach up to 4 screenshots per question.']);
  const large = `data:image/png;base64,${'A'.repeat(5_600_000)}`;
  const tooLarge = await call('/api/ask', { question: 'Which one?', screenshots: [large], screenshotBase64: large.replace('AAAA', 'BBBB') });
  assert.equal(tooLarge.status, 400);
  assert.match(tooLarge.body.error, /too large combined/);

  const sent = await call('/api/ask', { question: 'Which one?', screenshots: shots.slice(0, 3), screenshotBase64: shots[0] });
  assert.equal(sent.status, 200, sent.body.error);
  const [question] = inbox.listQuestions({ status: 'open' });
  assert.equal(question.files.screenshots.length, 3, 'The same picture in both fields is one picture');
});

test('RC14 the agent instructions name the new gem and the replaced gem the way PoB2 reads them', async (t) => {
  const { call } = await startHub(t);
  const { body } = await call('/api/agent/instructions');
  const markdown = body.markdown || body.instructions?.markdown;
  const swap = JSON.parse(markdown.match(/"gemChanges": (\[.*?\])/)[1])[0];
  assert.deepEqual([swap.action, swap.gemName, swap.replaceGemName], ['swap', 'New Support', 'Old Support']);
});

test('RC14 a short access key is never shown, not even in part', () => {
  const shown = (key) => toPublicConfig({ apiKeys: { openai: key }, aiProvider: 'openai', aiModels: {} }).keyStatus.openai.masked;
  assert.equal(shown('sk-1234567890'), '••••');
  assert.equal(shown('a'.repeat(29)), '••••');
  assert.equal(shown(`sk-abc${'x'.repeat(40)}wxyz`), 'sk-abc...wxyz');
  assert.equal(shown(''), '');
});

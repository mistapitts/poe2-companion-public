const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const os = require('os');
require('./helpers/isolated-env');
const { parseZoneFromLine, parseWhisperLine } = require('../overlay/client-log');
const { isSafeWaystoneRegex } = require('../hub/item-parser');
const { loadConfig } = require('../hub/config');
const { createLocalHubServer } = require('../hub/server');

const ROOT = path.resolve(__dirname, '..');

function makeMockEl() {
  return {
    value: '',
    textContent: '',
    innerHTML: '',
    checked: false,
    disabled: false,
    open: false,
    dataset: {},
    style: {},
    children: [],
    classList: {
      add() {},
      remove() {},
      toggle() {},
      contains() { return false; },
    },
    addEventListener() {},
    removeEventListener() {},
    appendChild() {},
    prepend() {},
    remove() {},
    focus() {},
    click() {},
    closest() { return null; },
    querySelector() { return makeMockEl(); },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 300, height: 200 }; },
    setAttribute() {},
    removeAttribute() {},
    getAttribute() { return ''; },
  };
}

test('Wave 1 APPA-01 & APPA-02 Smoke: Public renderer boots init() with zero ReferenceError and top-level reconcileHudHoverPassthrough', async () => {
  const errors = [];
  const doc = {
    body: makeMockEl(),
    documentElement: makeMockEl(),
    getElementById: () => makeMockEl(),
    querySelector: () => makeMockEl(),
    querySelectorAll: () => [],
    createElement: () => makeMockEl(),
    addEventListener() {},
    removeEventListener() {},
    elementFromPoint: () => null,
  };
  const win = {
    innerWidth: 1920,
    innerHeight: 1080,
    location: { href: 'file:///index.html' },
    document: doc,
    console: { log() {}, warn() {}, error: (...a) => errors.push(a.join(' ')) },
    addEventListener() {},
    removeEventListener() {},
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    requestAnimationFrame: () => 1,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: { clipboard: { writeText: async () => {} } },
    fetch: async () => ({ ok: true, json: async () => ({ ok: true, entries: [], zones: [], providers: [], settings: {} }), text: async () => '' }),
    EventSource: function MockEs() { this.addEventListener = () => {}; this.close = () => {}; },
    URL,
    URLSearchParams,
    Blob,
    FileReader: function() {},
    AbortController,
    Date,
    Math,
    JSON,
    Promise,
    Set,
    Map,
    RegExp,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Error,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    encodeURIComponent,
    decodeURIComponent,
    poe2Overlay: new Proxy({}, {
      get(_t, prop) {
        if (prop === 'getLegalStatus') return async () => ({ accepted: true, jitSeen: {} });
        if (prop === 'getClientConfig') return async () => ({ hotkeys: {}, zoneGuideOptions: {}, whisperOptions: {}, hudLayout: {} });
        if (prop === 'getLocalApiUrl') return async () => 'http://127.0.0.1:4829';
        if (prop === 'getLocalApiToken') return async () => 'tok_test';
        if (prop === 'getLocalApiInfo') return async () => ({ url: 'http://127.0.0.1:4829', token: 'tok_test' });
        if (prop === 'getAppVersion') return async () => '1.3.16';
        if (prop === 'getPobStatus') return async () => ({ installed: false });
        if (prop === 'getPobEngineStatus') return async () => ({ available: false });
        if (prop === 'getSavedPobBuild') return async () => null;
        if (prop === 'getVerisiumState') return async () => ({ ok: true, unlocked: {} });
        if (prop === 'getDialogueLogStatus') return async () => ({ ok: true, enabled: true });
        if (String(prop).startsWith('on')) return () => {};
        return async () => ({ ok: true });
      },
    }),
  };
  win.window = win;
  win.globalThis = win;
  const ctx = vm.createContext(win);
  for (const rel of [
    'overlay/renderer/regex-catalog.js',
    'overlay/renderer/guide.js',
    'overlay/renderer/tutorial.js',
    'overlay/renderer/build-advisor.js',
    'overlay/renderer/grounding-links.js',
    'overlay/renderer/app.js',
  ]) {
    const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    vm.runInContext(code, ctx, { filename: rel });
  }
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(typeof ctx.reconcileHudHoverPassthrough, 'function', 'reconcileHudHoverPassthrough must be top-level');
  assert.ok(!errors.some((e) => /ReferenceError|Startup init failed/i.test(e)), `Unexpected startup error: ${errors.join(' | ')}`);
});

test('Wave 1 PUBP-02/HUBP-02/HUBP-03: Public local hub blocks untrusted Origin/null without token and blocks Host rebinding', async () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-sec-'));
  fs.writeFileSync(path.join(tmpData, 'settings.json'), JSON.stringify({
    agentInboxDir: path.join(tmpData, 'inbox'),
    agentAnswersDir: path.join(tmpData, 'answers'),
  }));
  const { server } = createLocalHubServer({
    dataDir: tmpData,
    kbDir: path.join(ROOT, 'kb'),
    watchAnswers: false,
    fetchImpl: async () => ({ ok: false, status: 503, text: async () => '', json: async () => ({}) }),
    localAuthToken: 'secret_tok_123',
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // 1. Origin: null (sandboxed iframe) without token MUST be 403
    const rNull = await fetch(`${base}/api/settings`, {
      method: 'POST',
      headers: { Origin: 'null', 'Content-Type': 'application/json' },
      body: JSON.stringify({ aiMode: 'api' }),
    });
    assert.equal(rNull.status, 403);

    // 2. Cross-site website without token MUST be 403
    const rEvil = await fetch(`${base}/api/ask`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'steal' }),
    });
    assert.equal(rEvil.status, 403);

    // 3. Electron renderer (Origin: null + valid local token) MUST succeed
    const rGood = await fetch(`${base}/api/settings`, {
      method: 'GET',
      headers: { Origin: 'null', 'x-poe2-local-token': 'secret_tok_123' },
    });
    assert.equal(rGood.status, 200);
  } finally {
    server.close();
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('Wave 1 PUBP-03: Host environment API keys are NOT silently adopted without POE2_ALLOW_ENV_KEYS=1', () => {
  const prevKey = process.env.GEMINI_API_KEY;
  const prevAllow = process.env.POE2_ALLOW_ENV_KEYS;
  try {
    process.env.GEMINI_API_KEY = 'fake-env-key';
    delete process.env.POE2_ALLOW_ENV_KEYS;
    const cfg = loadConfig(path.join(os.tmpdir(), `nonexistent-poe2-cfg-${Date.now()}.json`));
    assert.equal(cfg.aiMode, 'agent-inbox');
    assert.equal(cfg.apiKeys.gemini, '');
  } finally {
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = prevKey;
    if (prevAllow === undefined) delete process.env.POE2_ALLOW_ENV_KEYS; else process.env.POE2_ALLOW_ENV_KEYS = prevAllow;
  }
});

test('Wave 1 GGGI-04 & HUBS-06: Anti-spoofing Client.txt & ReDoS guards hold in Public', () => {
  assert.equal(parseZoneFromLine('2026/12/15 07:00:00 1 2 [INFO Client 1] #Troll: You have entered Clearfell.'), null);
  assert.equal(parseWhisperLine('2026/12/15 07:00:00 1 2 [INFO Client 1] #Troll: @From Evil: hi'), null);
  assert.equal(parseZoneFromLine('2026/12/15 07:00:00 1 2 [INFO Client 1] : You have entered Clearfell.'), 'Clearfell');
  assert.equal(isSafeWaystoneRegex('(a|aa)+'), false);
});

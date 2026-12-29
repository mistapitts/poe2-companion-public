'use strict';
require('./helpers/isolated-env');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = (...parts) => fs.readFileSync(path.join(__dirname, '..', ...parts), 'utf8');
const html = read('overlay','renderer','index.html');
const app = read('overlay','renderer','app.js').replace(/\r\n/g, '\n');
const css = read('overlay','renderer','styles.css');

test('only the main Edit Goals control remains; settings use two columns and a responsive single-column fallback', () => {
  assert.equal((html.match(/id="build-coach-goals-btn"/g) || []).length, 1);
  assert.doesNotMatch(html, /id="build-(?:goal|intake)-edit-btn"/);
  // Personal Settings says it all; no section repeats whose settings they are.
  assert.doesNotMatch(html + app, /Your PC Only/);
  assert.doesNotMatch(html + app, /Only Affects Your PC/);
  assert.doesNotMatch(html + css, /settings-scope-badge/);
  assert.match(css, /\.settings-scope-grid\s*\{[^}]*grid-template-columns:repeat\(2,/);
  assert.match(css, /@media \(max-width:850px\).*settings-scope-grid\s*\{[^}]*grid-template-columns:minmax\(0,1fr\)/);
});

test('release version agrees across package, lockfile, app footer and top changelog entry', () => {
  const pkg = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  const release = JSON.parse(read('hub','changelog.json')).releases[0];
  assert.equal(pkg.version, '1.3.43');
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(release.version, pkg.version);
  assert.ok(html.includes('v' + pkg.version));
});

const { normalizeModelCouncil, resolveFeatureAi } = require('../hub/config');

test('retired Sol Max becomes Extra High in both Council and feature routing; other valid Max survives', () => {
  const slots = normalizeModelCouncil({ slots: [
    { provider:'openai', model:'gpt-6.2-sol', effort:'max' },
    { provider:'openai', model:'gpt-6.3-astra', effort:'max' },
  ] }).slots;
  assert.equal(slots[0].effort, 'xhigh');
  assert.equal(slots[1].effort, 'max');
  const base = { aiProvider:'openai', aiDefaultEffort:'max', aiModels:{ openai:'gpt-6.2-sol' } };
  assert.equal(resolveFeatureAi(base).reasoningEffort, 'xhigh');
  assert.equal(resolveFeatureAi({ ...base, aiModels:{ openai:'gpt-6.3-astra' } }).reasoningEffort, 'max');
});

test('effort menus immediately hide Max when selecting Sol and restore the option for other models', () => {
  const body = /^function syncEffortLimit\([^\n]*\) \{[\s\S]*?^\}/m.exec(app)?.[0];
  assert.ok(body);
  const option = { hidden:false, disabled:false };
  const field = { value:'max', querySelector:selector => selector === 'option[value="max"]' ? option : null };
  const context = vm.createContext({ field });
  vm.runInContext(body + "\nsyncEffortLimit(field, 'gpt-6.2-sol');", context);
  assert.deepEqual(option, { hidden:true, disabled:true });
  assert.equal(field.value, 'xhigh');
  vm.runInContext("syncEffortLimit(field, 'gpt-6.3-astra');", context);
  assert.deepEqual(option, { hidden:false, disabled:false });
  assert.equal(field.value, 'xhigh');
});

test('Public keeps local AI setup and does not introduce shared host controls or a new Ask model bar', () => {
  assert.match(html, /id="ai-setup-panel"|id="ai-mode-agent"/);
  assert.doesNotMatch(html, /id="(?:ask-model-selector-wrap|settings-[\w-]+-controls|host-admin-server-status)"/);
});

test('the shared focus amendment adds no server policy, auth panels or per-server override controls to Public', () => {
  assert.doesNotMatch(html, /id="(?:settings-server-admin-section|settings-admin-overrides-section|[\w-]+-model-policy-matrix|unlock-admin-btn)"/);
  assert.doesNotMatch(app, /\b(?:userCoachPreferences|adminPersonalOverride|askAiAllowedModels|coachAllowedModels)\b/);
  assert.match(html, /<div id="settings-form"[^>]*settings-scope-grid/);
});

function chatScrollFixture() {
  const declarations = ['chatScrollParents', 'isChatFeedNearBottom', 'scrollChatFeedToBottom'].map(name => {
    const match = app.match(new RegExp('^function ' + name + '\\([^\\n]*\\) \\{[\\s\\S]*?^\\}', 'm'));
    assert.ok(match, name);
    return match[0];
  });
  const frames = [], listeners = new Map();
  const ctx = vm.createContext({ requestAnimationFrame:cb => frames.push(cb) });
  vm.runInContext('const pendingChatScroll = new WeakMap();\n' + declarations.join('\n'), ctx);
  const scroller = (height, total) => ({
    scrollTop:0, scrollHeight:total, clientHeight:height, clientTop:0, parentElement:null,
    matches:() => true, getBoundingClientRect:() => ({top:100}),
    addEventListener:(name, fn) => listeners.set(name,fn), removeEventListener:name => listeners.delete(name),
  });
  const outer = scroller(360,900), feed = scroller(210,1500);
  feed.parentElement = outer;
  feed.getBoundingClientRect = () => ({ bottom:710-outer.scrollTop });
  return { ctx, frames, listeners, outer, feed };
}

test('opening a chat brings its newest reply inside the scrolling outer tab', () => {
  const {ctx,frames,outer,feed} = chatScrollFixture();
  ctx.scrollChatFeedToBottom(feed,{force:true});
  assert.equal(feed.scrollTop,1500);
  assert.equal(outer.scrollTop,251);
  frames.shift()();
  frames.shift()();
  assert.ok(feed.getBoundingClientRect().bottom <= outer.getBoundingClientRect().top + outer.clientHeight);
  assert.match(app,/scrollChatFeedToBottom\([^\n]+, \{ force: true \}\);/);
  assert.match(read('overlay','renderer','build-advisor.js'),/POE2_SCROLL_CHAT_BOTTOM\(thread, \{ force, wasNearBottom \}\)/);
});

test('live chat updates preserve manual scrolling, including a move between animation frames', () => {
  const {ctx,frames,listeners,outer,feed} = chatScrollFixture();
  feed.scrollTop=120;
  ctx.scrollChatFeedToBottom(feed);
  assert.equal(feed.scrollTop,120);
  assert.equal(outer.scrollTop,0);
  assert.equal(frames.length,0);
  ctx.scrollChatFeedToBottom(feed,{force:true});
  frames.shift()();
  outer.scrollTop=50;
  frames.shift()();
  assert.equal(outer.scrollTop,50);
  assert.equal(frames.length,0);
  assert.equal(listeners.size,0);
  ctx.scrollChatFeedToBottom(feed,{force:true});
  listeners.get('wheel')();
  feed.scrollTop=200;
  frames.shift()();
  assert.equal(feed.scrollTop,200);
});

test('the Slim Mode and close hints describe their real effects', () => {
  assert.match(html,/id="set-slim-mode"[^>]*>[^<]*Auto-Pause/);
  assert.match(html,/<kbd>Esc<\/kbd> or Click PoE 2 to Close/);
});


test('saved Sol Max migrates on read and is written canonically on save, without changing other models', () => {
  const { root } = require('./helpers/isolated-env');
  const { loadConfig, saveConfig } = require('../hub/config');
  const file = path.join(fs.mkdtempSync(path.join(root, 'sol-effort-')), 'settings.json');
  fs.writeFileSync(file, JSON.stringify({
    aiProvider:'openai', modelChoicesSaved:true, aiModels:{openai:'gpt-6.2-sol'}, aiDefaultEffort:'max',
    aiFeatureOverrides:{
      askAi:{model:'gpt-6.2-sol', provider:'openai', effort:'max'},
      goalTriage:{model:'', effort:'max'},
      buildCoach:{model:'gpt-6.3-astra', provider:'openai', effort:'max'},
    },
  }));
  const loaded = loadConfig(file);
  assert.equal(loaded.aiDefaultEffort,'xhigh');
  assert.equal(loaded.aiFeatureOverrides.askAi.effort,'xhigh');
  assert.equal(loaded.aiFeatureOverrides.goalTriage.effort,'xhigh');
  const saved = saveConfig({},file);
  const disk = JSON.parse(fs.readFileSync(file,'utf8'));
  assert.equal(saved.aiDefaultEffort,'xhigh');
  assert.equal(disk.aiDefaultEffort,'xhigh');
  assert.equal(disk.aiFeatureOverrides.askAi.effort,'xhigh');
  assert.equal(disk.aiFeatureOverrides.goalTriage.effort,'xhigh');
  assert.equal(disk.aiFeatureOverrides.buildCoach.effort,'max');

  // Switching to OpenAI Sol must never overwrite an explicitly saved Claude override's Max effort
  const claudeFile = path.join(fs.mkdtempSync(path.join(root, 'sol-claude-preserve-')), 'settings.json');
  saveConfig({
    aiProvider:'anthropic', modelChoicesSaved:true, aiModels:{ anthropic:'claude-sonnet-4-6' }, aiDefaultEffort:'high',
    aiFeatureOverrides:{ askAi:{ provider:'anthropic', model:'claude-sonnet-4-6', effort:'max' } },
  }, claudeFile);
  saveConfig({ aiProvider:'openai', aiModels:{ openai:'gpt-6.2-sol' } }, claudeFile);
  const backToClaude = saveConfig({ aiProvider:'anthropic', aiModels:{ anthropic:'claude-sonnet-4-6' } }, claudeFile);
  assert.equal(backToClaude.aiFeatureOverrides.askAi.effort, 'max');
});

test('Public Settings wraps the three hotkey controls in the narrow column', () => {
  assert.equal((html.match(/class="settings-ask-hotkey"/g)||[]).length,3);
  assert.match(css,/\.settings-ask-hotkeys \{ flex-wrap: wrap; \}/);
});


test('Public keeps its explicit Model Council switch without adding a fictional consent prompt or automatic paid escalation', () => {
  const direct = read('overlay','renderer','build-advisor.js');
  const server = read('hub','server.js');
  assert.match(html, /id="build-council-enabled-chk"\s*\/>\s*<span>Model Council<\/span>/);
  assert.doesNotMatch(html, /id="(?:coach-v2-send-preview|coach-v2-skip-confirm|set-coach-skip-confirm|coach-v2-auto-council|set-coach-auto-council)"/);
  assert.doesNotMatch(direct, /\b(?:autoCouncilOnNuance|skipSendConfirm)\b/);
  assert.match(direct, /const useCouncilNow = useCouncilOverride===true \|\| Boolean\(\$\('build-council-enabled-chk'\)\?\.checked\);/);
  assert.match(direct, /useCouncil: useCouncilNow,/);
  assert.match(server, /if \(useCouncil === true\) \{\s*councilMeta = await runPublicModelCouncil\(/);
});

test('the Public browser setting remains local and shared standing-review settings stay out of this edition', () => {
  assert.match(html,/id="set-trade-browser-only"[^>]*>\s*Use the trade website only on this PC/);
  const server = read('hub','server.js');
  const cfg = read('hub','config.js');
  assert.doesNotMatch(html + server + cfg, /council-standing-v1|coachStandingReviewVersion|unlimitedTurnApproved/);
});

test('an authored question requests a bottom snap while ordinary updates keep the existing scroll policy', () => {
  const ask = /^function appendAskChatMessage\([^\n]*\) \{[\s\S]*?^\}/m.exec(app)[0];
  const seen = [];
  const active = [];
  const ctx = vm.createContext({loadAskChatStore:() => ({active,archived:[]}),getHubBase:() => 'fixture',
    ASK_ARCHIVE_MAX_ACTIVE:25,trimAskChatStore:store => store,saveAskChatStore:() => true,
    renderAskChatThread:({force}) => seen.push(force)});
  vm.runInContext(ask,ctx);
  ctx.appendAskChatMessage({role:'user',text:'Fictional question'});
  ctx.appendAskChatMessage({role:'assistant',text:'Fictional answer'});
  assert.deepEqual(seen,[true,false]);
  const coach = read('overlay','renderer','build-advisor.js');
  assert.match(coach,/unansweredQuestion = userEntry;[\s\S]*?renderCoachThread\(\{ force: true \}\)/);
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
require('./helpers/isolated-env');
const { normalizeCharacterMemory, applyMemoryOps, formatMandatoryMemoryBlock, buildCompactCouncilMemorySummary } = require('../hub/coach-memory');
const { consolidateBuildMemory } = require('../hub/ai');
const { Pob2Bridge } = require('../overlay/pob-bridge');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const main = read('overlay/main.js');
const app = read('overlay/renderer/app.js');
const html = read('overlay/renderer/index.html');
const styles = read('overlay/renderer/styles.css');
const advisor = read('overlay/renderer/build-advisor.js');
const server = read('hub/server.js');

const now = '2026-12-20T00:00:00Z';

test('legacy character memory upgrades to v2 without losing historical messages or playstyle', () => {
  const legacy = {
    characterName: 'Example', updatedAt: now, playstyle: { buttonComfort: 'low' },
    dreamNotes: ['Use cold spells', 'Avoid glass cannon'], chatArchive: [{ role: 'user', text: 'Earlier conversation' }],
    cachedAnointments: ['Anoint one'], localFeedbackLog: [{ feedback: 'keep' }],
  };
  const migrated = normalizeCharacterMemory(legacy, 'Example');
  assert.equal(migrated.memorySchemaVersion, 2);
  assert.equal(migrated.playstyle.buttonComfort, legacy.playstyle.buttonComfort);
  assert.deepEqual(migrated.chatArchive, legacy.chatArchive);
  assert.deepEqual(migrated.cachedAnointments, legacy.cachedAnointments);
  assert.deepEqual(migrated.localFeedbackLog, legacy.localFeedbackLog);
  assert.deepEqual(migrated.decisions.map((d) => d.statement), legacy.dreamNotes);
  assert.ok(migrated.decisions.every((d) => d.id.startsWith('dec_') && d.status === 'active'));
  assert.deepEqual(normalizeCharacterMemory(legacy, 'Example').decisions, migrated.decisions);
});

test('memory operations update, supersede and retire ledger entries without reviving abandoned advice', () => {
  let memory = normalizeCharacterMemory({ characterName: 'Example', coreProfile: { intakeCompleted: true, economyMode: 'ssf', mustKeep: 'Lightning Spear' } }, 'Example');
  const priorProfile = { ...memory.coreProfile };
  memory = applyMemoryOps(memory, [{ op: 'add', topic: 'skill', statement: 'Cold setup' }, { op: 'add', topic: 'defense', statement: 'Weak defense' }], { source: 'dream', now });
  const [old, other] = memory.decisions;
  memory = applyMemoryOps(memory, [{ op: 'update', id: old.id, statement: 'Old cold setup' }, { op: 'supersede', id: old.id, replacementStatement: 'Lightning Spear setup' }, { op: 'retire', id: other.id }], { source: 'dream', now });
  const retired = memory.decisions.find((d) => d.id === old.id);
  const successor = memory.decisions.find((d) => d.id === retired.supersededBy);
  assert.equal(retired.status, 'superseded');
  assert.equal(successor.status, 'active');
  assert.equal(memory.decisions.find((d) => d.id === other.id).status, 'superseded');
  assert.deepEqual(memory.coreProfile, priorProfile);
  const block = formatMandatoryMemoryBlock(memory);
  assert.match(block, /CORE CHARACTER GOALS & HARD CONSTRAINTS/);
  assert.match(block, /ACTIVE BUILD DECISIONS/);
  assert.match(block, /MANDATORY READER RULE/);
  assert.match(block, /Lightning Spear/);
  assert.match(block, /ssf/i);
  const activeBlock = block.split('Recent retired decisions')[0];
  assert.doesNotMatch(activeBlock, /Old cold setup|Weak defense/);
  assert.match(block, /retired decisions \(do not restore\)/i);
  assert.ok(buildCompactCouncilMemorySummary(memory, { maxChars: 200 }).length <= 200);
  assert.ok(formatMandatoryMemoryBlock(memory, { maxChars: 240 }).length <= 240);
});

test('Public automatic memory consolidation is offline and preserves starter intake', async () => {
  const memory = normalizeCharacterMemory({ characterName: 'Example', coreProfile: { intakeCompleted: true, plannedGoal: 'Level to maps', economyMode: 'ssf' }, dreamNotes: ['Use cold spells'] }, 'Example');
  let fetchCalls = 0;
  const result = await consolidateBuildMemory({
    characterName: 'Example', existingMemory: memory,
    chatMessages: [{ role: 'user', text: 'Focus on shock' }],
    cfg: { aiMode: 'api' }, allowProvider: false,
    fetchImpl() { fetchCalls++; throw new Error('No network allowed'); },
  });
  assert.equal(fetchCalls, 0);
  assert.deepEqual(result.coreProfile, memory.coreProfile);
  assert.ok(result.dreamNotes.length > 0);
  assert.ok(result.decisions.some((d) => d.status === 'active' && /shock/i.test(d.statement)));
  assert.match(server, /formatMandatoryMemoryBlock/);
  assert.match(server, /allowProvider/);
});

test('explicit Public BYOK memory rollover uses one mocked provider call without grounding or hidden sends', async () => {
  const memory = normalizeCharacterMemory({ characterName: 'Example', coreProfile: { intakeCompleted: true, mustKeep: 'Keep Lightning Spear' }, dreamNotes: ['Old preference'] }, 'Example');
  const previousId = memory.decisions[0].id;
  const cfg = { aiMode: 'api', aiProvider: 'gemini', apiKeys: { gemini: 'synthetic-test-placeholder' } };
  const calls = [];
  const fetchImpl = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push(body);
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ ops: [{ op: 'supersede', id: previousId, replacementStatement: 'New preference' }] }) }] } }] }) };
  };
  const history = Array.from({ length: 35 }, (_, i) => ({ role: 'user', text: `Turn ${i}: ` + 'x'.repeat(1700) }));
  const input = { characterName: 'Example', existingMemory: memory, chatMessages: history, cfg, fetchImpl };
  await consolidateBuildMemory(input);
  assert.equal(calls.length, 0);
  const response = await consolidateBuildMemory({ ...input, allowProvider: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tools, undefined);
  const reviewed = JSON.parse(calls[0].contents[0].parts[0].text);
  assert.equal(reviewed.recentMessages.length, 30);
  assert.equal(reviewed.recentMessages[0].text.length, 1600);
  assert.match(reviewed.recentMessages[0].text, /^Turn 5:/);
  assert.deepEqual(response.coreProfile, memory.coreProfile);
  const prior = response.decisions.find((d) => d.id === previousId);
  assert.equal(prior.status, 'superseded');
  assert.ok(response.decisions.some((d) => d.id === prior.supersededBy && d.statement === 'New preference'));
});

test('per-character storage retains 400 unclipped archive entries, intake, decisions and character separation', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-public-memory-v2-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bridge = new Pob2Bridge({ userDataDir: root });
  const memPath = path.join(root, 'builds', 'Example.memory.json');
  fs.writeFileSync(memPath, JSON.stringify({ characterName: 'Example', dreamNotes: ['An old choice'], playstyle: { farmingGoal: 'balanced' } }));
  const previous = bridge.loadCharacterMemory('Example');
  assert.equal(previous.memorySchemaVersion, 2);
  assert.ok(previous.decisions.some((d) => /old choice/.test(d.statement)));
  const archive = Array.from({ length: 402 }, (_, i) => ({ role: 'user', text: 'x'.repeat(2500) + `Tail-${i}`, at: String(i) }));
  const next = bridge.saveCharacterMemory('Example', { coreProfile: { intakeCompleted: true, plannedGoal: 'Level to maps' }, chatArchive: archive });
  assert.equal(next.chatArchive.length, 400);
  assert.equal(next.chatArchive.at(-1).text, archive.at(-1).text);
  assert.equal(bridge.loadCharacterMemory('Example').coreProfile.plannedGoal, 'Level to maps');
  assert.equal(bridge.loadCharacterMemory('Other').coreProfile.intakeCompleted, false);
  assert.ok(bridge.loadCharacterMemory('Example').decisions.some((d) => /old choice/.test(d.statement)));
  assert.equal(fs.readdirSync(path.join(root, 'builds')).some((name) => name.endsWith('.tmp')), false);
});

test('Public intake controls are unique, local, connected to character memory, and match Build Guidance dropdowns', () => {
  for (const id of ['build-coach-intake-card', 'build-intake-skip-btn', 'build-intake-goal', 'build-intake-buttons', 'build-intake-planned', 'build-intake-style', 'build-intake-economy', 'build-intake-must-keep', 'build-intake-save-btn', 'build-coach-intake-summary', 'build-intake-edit-btn']) {
    assert.equal(html.match(new RegExp(`id="${id}"`, 'g'))?.length, 1, id);
    assert.ok(advisor.includes(id), `${id} renderer wiring`);
  }
  const extractOptions = (selectId) => {
    const start = html.indexOf(`id="${selectId}"`);
    assert.ok(start >= 0, selectId);
    const end = html.indexOf('</select>', start);
    return [...html.slice(start, end).matchAll(/<option value="([^"]+)"[^>]*>([^<]+)<\/option>/g)]
      .map(([, val, label]) => `${val}:${label.trim()}`);
  };
  assert.deepEqual(extractOptions('build-intake-buttons'), extractOptions('build-buttons-select'));
  assert.deepEqual(extractOptions('build-intake-goal'), extractOptions('build-goal-select'));
  assert.match(html, /Character Coaching Setup \(\$0/);
  assert.match(advisor, /persistMemoryPatch/);
  assert.match(advisor, /existingMemory/);
  assert.match(advisor, /characterMemory/);
  assert.match(advisor, /allowProvider/);
  assert.doesNotMatch(html, /\bSquad\b|\.onrender\.com/i);
});

test('Slim Mode retains Auto-Pause default and skips all automatic OCR and native input', async () => {
  assert.match(main, /slimMode:\s*false/);
  assert.match(main, /autoPauseOnOpen:\s*true/);
  const pauseCode = main.slice(main.indexOf('async function maybePausePoe2BeforeOpening('), main.indexOf('let askScreenshotInFlight'));
  const context = {
    loadClientConfig: () => ({ slimMode: true, autoPauseOnOpen: true }),
    isSafeTownOrHideout: () => false,
    logWatcher: null,
    winInput: new Proxy({}, { get() { throw new Error('Must not access game input'); } }),
  };
  const result = await vm.runInNewContext(`${pauseCode}\nmaybePausePoe2BeforeOpening()`, context);
  assert.equal(result.paused, false);
  assert.equal(result.reason, 'slim-mode');
  const timerCode = main.slice(main.indexOf('function armFocusPoll('), main.indexOf('async function syncPoe2FocusAndMacros('));
  const intervals = [];
  const cleared = [];
  vm.runInNewContext(`${timerCode}\narmFocusPoll({slimMode:false}); armFocusPoll({slimMode:true});`, {
    focusPollTimer: null, syncPoe2FocusAndMacros() {},
    setInterval(_cb, delay) { intervals.push(delay); return intervals.length; },
    clearInterval(id) { cleared.push(id); },
  });
  assert.deepEqual(intervals, [350, 650]);
  assert.deepEqual(cleared, [1]);
  assert.match(main, /current\.slimMode !== next\.slimMode\) armFocusPoll\(next\)/);
  assert.match(main, /if \(next\.slimMode\) next\.pobLabAutoMode = 'manual'/);
  assert.match(app, /if \(!state\.clientConfig\?\.slimMode\) loadKbList\(\)/);
  assert.match(app, /document\.body\.classList\.toggle\('slim-mode', enabled\)/);
  assert.match(app, /if \(tab === 'kb'\) loadKbList\(\)/);
  assert.match(app, /if \(tab === 'ninja'\) loadNinjaHub\(\)/);
  assert.ok(advisor.includes('onSlimModeChanged'));
});

test('Slim Mode onboarding and Settings expose controls and all three PC tiers', () => {
  for (const id of ['tut-page1-name-wrap', 'tut-slim-mode', 'tut-spec-sheet', 'set-slim-mode', 'settings-spec-sheet']) assert.match(html, new RegExp(`id="${id}"`));
  const docs = read('README.md');
  for (const label of ['Slim Mode Minimum', 'Standard Mode Minimum', 'Recommended', '4-core CPU', '6-core CPU', '8-core+', '16 GB RAM', '32 GB RAM', 'NVMe SSD']) {
    assert.ok(html.includes(label), `spec sheet ${label}`);
    assert.ok(docs.includes(label), `README ${label}`);
  }
  assert.match(styles, /body\.slim-mode/);
  assert.match(styles, /backdrop-filter:\s*none/);
  assert.match(styles, /animation:\s*none/);
  assert.match(styles, /transition:\s*none/);
  assert.match(read('overlay/renderer/tutorial.js'), /Slim Mode/);
  assert.ok(app.indexOf('await requireLegalAcceptance()') < app.indexOf('applySlimModeConfig();', app.indexOf('async function init()')));
});

const { QUEST_DIALOGUE_RULES, parseQuestAndBuffEventLine } = require('../overlay/client-log');
const zones = JSON.parse(read('kb/campaign_zones.json')).zones;
const byName = new Map(zones.map((zone) => [zone.name, zone]));
const guideVM = { window: {} };
vm.runInNewContext(read('overlay/renderer/guide.js'), guideVM);
const { applyPrerequisiteQuestCompletions } = guideVM.window.POE2_GUIDE;
const log = (payload) => `2026/12/20 10:30:15 1 2 [INFO Client 1] ${payload}`;

test('all source-backed dialogue rules use canonical KB zones across Acts 1–6', () => {
  assert.ok(QUEST_DIALOGUE_RULES.length >= 30);
  const acts = new Set();
  for (const rule of QUEST_DIALOGUE_RULES) {
    for (const name of [rule.completedZone, rule.nextZone, ...rule.allowedZones, ...rule.completedPrerequisites]) {
      assert.ok(byName.has(name), `Unknown zone: ${name}`);
    }
    for (const name of rule.allowedZones) acts.add(byName.get(name).act);
    assert.ok(rule.phase === 'encounter' || rule.phase === 'complete');
    if (rule.phase === 'encounter') assert.ok(!rule.allowedZones.includes(rule.completedZone));
  }
  for (let act = 1; act <= 6; act++) assert.ok(acts.has(act), `Act ${act} missing`);
});

test('source-backed dialogue fragments detect encounters and completion in all six acts without completing the active encounter early', () => {
  const samples = [
    ['The Executioner: Justice will be served!', 'Ogham Village', 'Ogham Farmlands', 'encounter'],
    ['Jamanra, the Risen King: Face oblivion!', 'The Halani Gates', "Traitor's Passage", 'encounter'],
    ['Ketzuli, High Priest of the Sun: The light shall... remain.', 'Temple of Kopec', 'Temple of Kopec', 'complete'],
    ['Krutog, Lord of Kin: Bring sulphite!', 'Volcanic Warrens', 'Isle of Kin', 'encounter'],
    ['Lumerius, the Saviour: I have failed you... mother.', 'Square of the Saviour', 'Square of the Saviour', 'complete'],
    ['The Hooded One: At last... it is done.', 'Nexus of Nightmare', 'Nexus of Nightmare', 'complete'],
  ];
  for (const [payload, zone, done, phase] of samples) {
    const ev = parseQuestAndBuffEventLine(log(payload), zone);
    assert.equal(ev?.kind, 'quest-complete', `${zone}: ${payload}`);
    assert.equal(ev.phase, phase);
    assert.equal(ev.completedZone, done);
    assert.equal(ev.zone, zone);
    const patch = applyPrerequisiteQuestCompletions(zones, { questProgressOrder: 0, checkedRewards: ['existing'] }, ev.completedZone, ev.completedPrerequisites);
    assert.ok(patch.completedDialogueZones.includes(done));
    if (phase === 'encounter') assert.ok(!patch.completedDialogueZones.includes(zone), `Encounter cannot complete ${zone}`);
    assert.equal(patch.checkedRewards, undefined);
    assert.equal(parseQuestAndBuffEventLine(log(payload), 'Unrelated Zone'), null);
    for (const channel of ['#', '$', '%', '&', '@', ':']) {
      assert.equal(parseQuestAndBuffEventLine(log(channel + payload), zone), null, `${channel} spoof`);
    }
  }
});

test('prerequisite helper retains evidence monotonically and excludes unrelated optional branches or reward flags', () => {
  const evt = parseQuestAndBuffEventLine(log('Lumerius, the Saviour: I have failed you... mother.'), 'Square of the Saviour');
  const patch = applyPrerequisiteQuestCompletions(zones, { visitedZones: ['Clearfell'], completedDialogueZones: ['Clearfell'], questProgressOrder: 80, checkedRewards: ['existing'] }, evt.completedZone, [
    ...evt.completedPrerequisites, 'Blighted Crypt', 'Den of Pleasure', 'Freythorn', 'The Venom Crypts', 'The Molten Vault', 'The Grand Arena',
  ]);
  assert.ok(patch.visitedZones.includes('Clearfell'));
  assert.ok(patch.completedDialogueZones.includes('Square of the Saviour'));
  for (const name of ['Blighted Crypt', 'Den of Pleasure', 'Freythorn', 'The Venom Crypts', 'The Molten Vault', 'The Grand Arena']) assert.ok(!patch.completedDialogueZones.includes(name));
  assert.equal(patch.questProgressOrder, 80);
  assert.equal(patch.checkedRewards, undefined);
  const optional = parseQuestAndBuffEventLine(log('Elwynian: Do not tell Cedrus about this.'), 'Blighted Crypt');
  assert.equal(optional?.optional, true);
  const direct = applyPrerequisiteQuestCompletions(zones, { questProgressOrder: 80 }, optional.completedZone, optional.completedPrerequisites);
  assert.ok(direct.completedDialogueZones.includes('Blighted Crypt'));
  assert.equal(direct.questProgressOrder, 80);
  assert.ok(app.includes('applyPrerequisiteQuestCompletions'));
  assert.ok(main.includes('patch.completedDialogueZones'));
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
require('./helpers/isolated-env');
const {
  sanitizeCoreProfilePatch, applyCoreProfilePatch, normalizeCharacterMemory,
  applyMemoryOps, projectDreamNotes, formatMandatoryMemoryBlock,
} = require('../hub/coach-memory');
const { Pob2Bridge } = require('../overlay/pob-bridge');
const { createLocalHubServer } = require('../hub/server');
const { parsePobXml } = require('../hub/pob-parser');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const fixtureTime = '2026-12-20T00:00:00.000Z';
const goalSnapshot = (memory) => structuredClone({ coreProfile: memory.coreProfile, playstyle: memory.playstyle, decisions: memory.decisions });

function fixture(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function seedMemory(name) {
  const initial = normalizeCharacterMemory({
    characterName: name, updatedAt: fixtureTime,
    coreProfile: { intakeCompleted: true, targetContent: 'mapping', plannedGoal: 'Map fast', economyMode: 'trade-budget', mustKeep: 'Lightning Spear', playstyleFeel: 'Easy mapping' },
    playstyle: { farmingGoal: 'mapping', buttonComfort: 'chill', deathPattern: 'Physical hits' },
    chatMessages: [{ role: 'user', text: 'Original conversation', at: fixtureTime }],
    cachedAnointments: ['Keep this unrelated cache'],
  }, name);
  const { appliedOps: _appliedOps, ...memory } = applyMemoryOps(initial, [
    { op: 'add', topic: 'archetype', statement: 'Fast mapper' },
    { op: 'add', topic: 'defense', statement: 'Keep capped resistances' },
  ], { source: 'intake', now: fixtureTime });
  return memory;
}

test('AI goal patch sanitization admits only declared plain-object fields and exact bounds', () => {
  assert.equal(sanitizeCoreProfilePatch(null), null);
  assert.equal(sanitizeCoreProfilePatch([]), null);
  assert.equal(sanitizeCoreProfilePatch({ reason: 'No actual goal change' }), null);
  assert.equal(sanitizeCoreProfilePatch({ targetContent: 'leveling', buttonComfort: 'fast', unknown: 'injected' }), null);
  const inherited = Object.create({ targetContent: 'mapping' });
  assert.equal(sanitizeCoreProfilePatch(inherited), null);
  const accessor = {};
  Object.defineProperty(accessor, 'targetContent', { get() { throw new Error('Must not invoke getter'); } });
  assert.equal(sanitizeCoreProfilePatch(accessor), null);
  const patch = sanitizeCoreProfilePatch({
    targetContent: 'all-rounder', buttonComfort: 'combo', buildStyle: 'diy', economyMode: 'ssf',
    plannedGoal: 'A'.repeat(480), mustKeep: '', avoidThings: 'B'.repeat(350), extraNotes: 'hello\u0000\nworld',
    reason: 'R'.repeat(250), playstyleFeel: 'Unapproved model field', decisions: [], chatMessages: [],
  });
  assert.deepEqual(Object.keys(patch).sort(), ['avoidThings', 'buildStyle', 'buttonComfort', 'economyMode', 'extraNotes', 'mustKeep', 'plannedGoal', 'reason', 'targetContent'].sort());
  assert.equal(patch.targetContent, 'balanced');
  assert.equal(patch.buttonComfort, 'combo');
  assert.equal(patch.plannedGoal.length, 400);
  assert.equal(patch.mustKeep, '');
  assert.equal(patch.avoidThings.length, 300);
  assert.equal(patch.extraNotes, 'helloworld');
  assert.equal(patch.reason.length, 200);
});

test('goal pivot synchronizes guidance and supersedes archetype while preserving exact previous memory', () => {
  const old = seedMemory('Pivot');
  const oldSnapshot = goalSnapshot(old);
  const result = applyCoreProfilePatch(old, { targetContent: 'bossing', buttonComfort: 'combo', mustKeep: '', reason: 'Player switched to bossing' }, {
    source: 'coach', now: '2026-12-20T01:00:00.000Z',
  });
  assert.equal(result.changed, true);
  assert.deepEqual(result.previousCoreProfile, oldSnapshot.coreProfile);
  assert.deepEqual(result.previousPlaystyle, oldSnapshot.playstyle);
  assert.deepEqual(result.previousDecisions, oldSnapshot.decisions);
  assert.deepEqual(goalSnapshot(old), oldSnapshot);
  assert.equal(result.memory.coreProfile.targetContent, 'bossing');
  assert.equal(result.memory.coreProfile.mustKeep, '');
  assert.equal(result.memory.playstyle.farmingGoal, 'bossing');
  assert.equal(result.memory.playstyle.buttonComfort, 'combo');
  assert.equal(result.memory.coreProfile.intakeCompleted, true);
  assert.equal(result.memory.coreProfile.intakeSkipped, false);
  const prior = result.memory.decisions.find((d) => d.statement === 'Fast mapper');
  assert.equal(prior.status, 'superseded');
  const successor = result.memory.decisions.find((d) => d.id === prior.supersededBy);
  assert.equal(successor.status, 'active');
  assert.match(successor.statement, /Player switched to bossing/);
  assert.ok(result.memory.decisions.some((d) => d.topic === 'defense' && d.status === 'active'));
  assert.deepEqual(result.memory.dreamNotes, projectDreamNotes(result.memory));
  const activeBlock = formatMandatoryMemoryBlock(result.memory).split('Recent retired decisions')[0];
  assert.ok(activeBlock.includes('bossing') && !activeBlock.includes('Fast mapper'));
  const invalid = applyCoreProfilePatch(old, { reason: 'No change' });
  assert.equal(invalid.changed, false);
  assert.equal(invalid.previousCoreProfile, null);
  assert.equal(invalid.previousPlaystyle, null);
  assert.equal(invalid.previousDecisions, null);
});

test('local memory command commits goals, history and ledger atomically, Undo restores exact scoped fields and keeps newer unrelated data', (t) => {
  const dir = fixture(t, 'poe2-public-goal-pivot-');
  const bridge = new Pob2Bridge({ userDataDir: dir });
  const old = bridge.saveCharacterMemory('Pivot', seedMemory('Pivot'));
  const expected = goalSnapshot(old);
  // The compare-and-swap accepts property reordering through JSON IPC.
  expected.coreProfile = Object.fromEntries(Object.entries(expected.coreProfile).reverse());
  const history = [...old.chatMessages, { role: 'assistant', text: 'Changed to bosses', at: fixtureTime }];
  const applied = bridge.saveCharacterMemory('Pivot', {
    goalUpdate: { coreProfilePatch: { targetContent: 'bossing', buttonComfort: 'combo', reason: 'Player explicitly pivoted' }, source: 'coach', expected },
    chatMessages: history, recommendationHistory: [{ kind: 'coach', summary: 'Updated content goals' }],
    coreProfile: { playstyleFeel: 'AI must not overwrite manual preference' },
  });
  const change = applied.goalChange;
  assert.equal(change.applied, true);
  assert.equal(applied.coreProfile.targetContent, 'bossing');
  assert.equal(applied.playstyle.farmingGoal, 'bossing');
  assert.equal(applied.playstyle.buttonComfort, 'combo');
  assert.equal(applied.coreProfile.playstyleFeel, old.coreProfile.playstyleFeel);
  assert.deepEqual(applied.chatMessages, history);
  assert.deepEqual(change.previousCoreProfile, old.coreProfile);
  assert.deepEqual(change.previousPlaystyle, old.playstyle);
  assert.deepEqual(change.previousDecisions, old.decisions);
  assert.deepEqual(change.expectedCoreProfile, applied.coreProfile);
  assert.deepEqual(change.expectedPlaystyle, applied.playstyle);
  assert.deepEqual(change.expectedDecisions, applied.decisions);
  const memPath = path.join(dir, 'builds', 'Pivot.memory.json');
  const disk = JSON.parse(fs.readFileSync(memPath, 'utf8'));
  for (const transient of ['goalUpdate', 'undoGoalUpdate', 'goalChange']) assert.equal(Object.hasOwn(disk, transient), false);
  const newerHistory = [...history, { role: 'user', text: 'A follow-up after the change', at: fixtureTime }];
  bridge.saveCharacterMemory('Pivot', { chatMessages: newerHistory, cachedAnointments: ['New unrelated cache'] });
  const undone = bridge.saveCharacterMemory('Pivot', { undoGoalUpdate: change });
  assert.deepEqual(undone.goalChange, { applied: true, undone: true });
  assert.deepEqual(goalSnapshot(undone), goalSnapshot(old));
  assert.deepEqual(undone.dreamNotes, projectDreamNotes(old));
  assert.deepEqual(undone.chatMessages, newerHistory);
  assert.deepEqual(undone.cachedAnointments, ['New unrelated cache']);
  assert.deepEqual(undone.recommendationHistory, applied.recommendationHistory);
  assert.ok(!fs.readdirSync(path.join(dir, 'builds')).some((name) => name.endsWith('.tmp')));
});

test('stale or wrong-character goal commands cannot write any disk fields or roll back newer goals', (t) => {
  const dir = fixture(t, 'poe2-public-goal-cas-');
  const bridge = new Pob2Bridge({ userDataDir: dir });
  const original = bridge.saveCharacterMemory('Pivot', seedMemory('Pivot'));
  const other = bridge.saveCharacterMemory('Other', { ...seedMemory('Other'), coreProfile: { intakeCompleted: true, targetContent: 'balanced', plannedGoal: 'Another character' } });
  const first = bridge.saveCharacterMemory('Pivot', { goalUpdate: { coreProfilePatch: { targetContent: 'bossing' }, expected: goalSnapshot(original), source: 'coach' } });
  assert.equal(first.goalChange.applied, true);
  const next = bridge.saveCharacterMemory('Pivot', { goalUpdate: { coreProfilePatch: { targetContent: 'balanced' }, expected: goalSnapshot(first), source: 'intake' }, coreProfile: { playstyleFeel: 'New manual preference' } });
  assert.equal(next.goalChange.applied, true);
  assert.equal(next.coreProfile.playstyleFeel, 'New manual preference');
  const pivotPath = path.join(dir, 'builds', 'Pivot.memory.json');
  const otherPath = path.join(dir, 'builds', 'Other.memory.json');
  const pivotBytes = fs.readFileSync(pivotPath, 'utf8');
  const otherBytes = fs.readFileSync(otherPath, 'utf8');
  const stale = bridge.saveCharacterMemory('Pivot', {
    goalUpdate: { coreProfilePatch: { targetContent: 'mapping' }, expected: goalSnapshot(original), source: 'coach' },
    chatMessages: [], coreProfile: { plannedGoal: 'Stale overwrite' },
  });
  assert.deepEqual(stale.goalChange, { applied: false, reason: 'stale' });
  assert.deepEqual(bridge.saveCharacterMemory('Pivot', { undoGoalUpdate: first.goalChange }).goalChange, { applied: false, reason: 'stale' });
  assert.deepEqual(bridge.saveCharacterMemory('Other', { undoGoalUpdate: next.goalChange }).goalChange, { applied: false, reason: 'stale' });
  assert.equal(fs.readFileSync(pivotPath, 'utf8'), pivotBytes);
  assert.equal(fs.readFileSync(otherPath, 'utf8'), otherBytes);
  assert.deepEqual(goalSnapshot(bridge.loadCharacterMemory('Other')), goalSnapshot(other));
  const bad = bridge.saveCharacterMemory('Pivot', { goalUpdate: { coreProfilePatch: { irrelevant: true }, expected: goalSnapshot(next) } });
  assert.deepEqual(bad.goalChange, { applied: false, reason: 'invalid' });
  assert.equal(fs.readFileSync(pivotPath, 'utf8'), pivotBytes);
});

test('same-value AI goal proposal is a true no-op, but a manual feel-only edit remains atomic and undoable', (t) => {
  const dir = fixture(t, 'poe2-public-goal-noop-');
  const bridge = new Pob2Bridge({ userDataDir: dir });
  const old = bridge.saveCharacterMemory('Pivot', seedMemory('Pivot'));
  const diskPath = path.join(dir, 'builds', 'Pivot.memory.json');
  const bytes = fs.readFileSync(diskPath, 'utf8');
  const noOp = bridge.saveCharacterMemory('Pivot', { goalUpdate: { coreProfilePatch: { targetContent: 'mapping', buttonComfort: 'chill' }, expected: goalSnapshot(old), source: 'coach' }, coreProfile: { playstyleFeel: 'AI cannot change this' } });
  assert.deepEqual(noOp.goalChange, { applied: false, reason: 'unchanged' });
  assert.equal(fs.readFileSync(diskPath, 'utf8'), bytes);
  const manual = bridge.saveCharacterMemory('Pivot', { goalUpdate: { coreProfilePatch: { targetContent: 'mapping', buttonComfort: 'chill' }, expected: goalSnapshot(old), source: 'intake' }, coreProfile: { playstyleFeel: 'My new free-text preference' } });
  assert.equal(manual.goalChange.applied, true);
  assert.equal(manual.coreProfile.playstyleFeel, 'My new free-text preference');
  assert.deepEqual(manual.decisions, old.decisions);
  assert.deepEqual(manual.goalChange.previousCoreProfile, old.coreProfile);
  assert.notEqual(manual.coreProfile.updatedAt, old.coreProfile.updatedAt);
  const restored = bridge.saveCharacterMemory('Pivot', { undoGoalUpdate: manual.goalChange });
  assert.deepEqual(goalSnapshot(restored), goalSnapshot(old));
});

test('Public normal BYOK chat returns sanitized coreProfilePatch and prompt requires explicit player correction', async (t) => {
  const dir = fixture(t, 'poe2-public-goal-api-');
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({
    agentInboxDir: path.join(dir, 'inbox'), agentAnswersDir: path.join(dir, 'answers'),
    aiMode: 'api', aiProvider: 'gemini', apiKeys: { gemini: 'synthetic-test-placeholder' }, geminiSearchGrounding: false,
  }));
  let providerCalls = 0;
  const responses = [
    { answer: 'Updated goals.', coreProfilePatch: { targetContent: 'bossing', buttonComfort: 'combo', plannedGoal: 'Focus on pinnacle bosses', mustKeep: '', reason: 'Player requested a new path', privateUnknown: 'drop me' } },
    { answer: 'Ordinary advice.', coreProfilePatch: { unsupported: 'drop me' } },
    { answer: 'A recommendation only.' },
  ];
  const { server } = createLocalHubServer({ dataDir: dir, watchAnswers: false,
    safeStorage: { isEncryptionAvailable: () => false },
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body);
      const system = body.system_instruction.parts[0].text;
      assert.match(system, /8\. CHARACTER GOAL CORRECTIONS: ONLY when the player explicitly/);
      assert.match(system, /"coreProfilePatch": null/);
      assert.match(system, /brief plain-English "reason"/);
      assert.equal(body.tools, undefined);
      const response = responses[providerCalls++];
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(response) }] } }] }));
    },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/api/build/chat`;
    const build = parsePobXml('<PathOfBuilding2><Build level="60" className="Huntress" ascendClassName="Amazon"><PlayerStat stat="Life" value="1200"/></Build><Tree/><Skills/><Items/></PathOfBuilding2>', { characterNameHint: 'Pivot' });
    const post = async (question) => {
      const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ build, question, characterMemory: seedMemory('Pivot'), pobEngineAvailable: false }) });
      assert.equal(response.status, 200);
      return response.json();
    };
    const changed = await post('My original mapping goal is wrong. I now want bossing and combo buttons.');
    assert.deepEqual(changed.coreProfilePatch, { targetContent: 'bossing', buttonComfort: 'combo', plannedGoal: 'Focus on pinnacle bosses', mustKeep: '', reason: 'Player requested a new path' });
    assert.equal(changed.edition, 'public');
    assert.equal((await post('Should I switch my gloves?')).coreProfilePatch, null);
    assert.equal((await post('What are possible upgrade paths?')).coreProfilePatch, null);
    assert.equal(providerCalls, 3);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('actual renderer intake controller cancels drafts, syncs Guidance both ways and fences Undo by character/load generation', async (t) => {
  const dir = fixture(t, 'poe2-public-goal-renderer-');
  const bridge = new Pob2Bridge({ userDataDir: dir });
  const original = bridge.saveCharacterMemory('Pivot', seedMemory('Pivot'));
  const fields = new Map();
  const elements = (id) => {
    if (!fields.has(id)) {
      const classes = new Set();
      fields.set(id, {
        value: '', textContent: '', title: '', disabled: false,
        classList: { toggle(name, enabled) { if (enabled) classes.add(name); else classes.delete(name); }, contains(name) { return classes.has(name); } },
        focus() {}, querySelector() { return null; }, appendChild() {},
      });
    }
    return fields.get(id);
  };
  let saves = 0;
  const context = {
    bState: { build: { characterName: 'Pivot' }, memory: original, playstyle: { ...original.playstyle } },
    savedBuildLoadSeq: 1, memorySaveSeq: 0, memorySaveAppliedSeq: 0,
    intakeFormCharacter: null, intakeEditing: false, intakeEditExpected: null, intakeSavingCharacter: null,
    goalUndo: null, goalUndoBusy: false, dreamSaveInFlight: false,
    $: elements,
    document: { createElement() { return { dataset: {} }; } },
    api: { pobSaveMemory(character, patch) { saves++; return bridge.saveCharacterMemory(character, JSON.parse(JSON.stringify(patch))); } },
    renderHistoryPanel() {}, renderFeatureAnswers() {}, showToast() {}, bumpCalcRev() {}, runLabAfterChange() {},
    syncPlaystyleControlsFromState() {
      elements('build-goal-select').value = context.bState.playstyle.farmingGoal;
      elements('build-buttons-select').value = context.bState.playstyle.buttonComfort;
    },
  };
  vm.createContext(context);
  const js = read('overlay/renderer/build-advisor.js');
  const start = js.indexOf('    async function persistMemoryPatch(');
  const end = js.indexOf('    async function addRecommendationHistory(', start);
  assert.ok(start >= 0 && end > start);
  vm.runInContext(js.slice(start, end), context);
  const run = (expression) => vm.runInContext(expression, context);
  run('renderCoachIntake()');
  assert.equal(elements('build-coach-intake-card').classList.contains('hidden'), true);
  run('openCoachIntakeEdit()');
  assert.equal(elements('build-coach-intake-card').classList.contains('hidden'), false);
  assert.equal(elements('build-intake-save-btn').textContent, 'Update Character Goals ($0)');
  assert.equal(elements('build-intake-skip-btn').textContent, 'Cancel');
  elements('build-intake-goal').value = 'bossing';
  await run('saveCoachIntake({ skip: true })');
  assert.equal(saves, 0);
  assert.equal(bridge.loadCharacterMemory('Pivot').coreProfile.targetContent, 'mapping');
  assert.equal(elements('build-coach-intake-card').classList.contains('hidden'), true);

  run('openCoachIntakeEdit()');
  elements('build-intake-goal').value = 'bossing';
  elements('build-intake-buttons').value = 'combo';
  await run('saveCoachIntake()');
  assert.equal(bridge.loadCharacterMemory('Pivot').coreProfile.targetContent, 'bossing');
  assert.equal(elements('build-goal-select').value, 'bossing');
  assert.equal(elements('build-buttons-select').value, 'combo');
  run('openCoachIntakeEdit()');
  elements('build-intake-planned').value = 'Unsaved draft';
  await run("saveGuidanceGoalPatch({ targetContent: 'balanced', buttonComfort: 'chill' })");
  assert.equal(elements('build-intake-goal').value, 'balanced');
  assert.equal(elements('build-intake-buttons').value, 'chill');
  assert.equal(elements('build-intake-planned').value, 'Unsaved draft');
  assert.equal(bridge.loadCharacterMemory('Pivot').coreProfile.targetContent, 'balanced');
  await run('saveCoachIntake({ skip: true })');

  const beforeAi = bridge.loadCharacterMemory('Pivot');
  const applied = bridge.saveCharacterMemory('Pivot', { goalUpdate: { coreProfilePatch: { targetContent: 'bossing' }, expected: goalSnapshot(beforeAi), source: 'coach' } });
  assert.equal(applied.goalChange.applied, true);
  const { goalChange, ...savedMemory } = applied;
  context.bState.memory = savedMemory;
  context.goalUndo = { character: 'Pivot', loadSeq: 1, change: goalChange };
  run('renderGoalUpdateBanner()');
  assert.equal(elements('build-coach-goal-update-banner').classList.contains('hidden'), false);
  await run('undoCoachGoalUpdate()');
  assert.deepEqual(goalSnapshot(bridge.loadCharacterMemory('Pivot')), goalSnapshot(beforeAi));
  assert.equal(elements('build-coach-goal-update-banner').classList.contains('hidden'), true);
  const savesBeforeSwitch = saves;
  context.goalUndo = { character: 'Pivot', loadSeq: 1, change: goalChange };
  context.bState.build.characterName = 'Other';
  context.savedBuildLoadSeq = 2;
  await run('undoCoachGoalUpdate()');
  assert.equal(saves, savesBeforeSwitch);
});

test('editable Public goals, Undo banner and dominant Coach chat are wired without hosted features', () => {
  const html = read('overlay/renderer/index.html');
  const css = read('overlay/renderer/styles.css');
  const js = read('overlay/renderer/build-advisor.js');
  for (const id of ['build-coach-goals-btn', 'build-coach-goal-update-banner', 'build-coach-goal-update-summary', 'build-goal-undo-btn', 'build-goal-edit-btn', 'build-intake-save-btn', 'build-intake-goal', 'build-intake-buttons', 'build-intake-feel', 'build-coach-thread']) {
    assert.equal(html.match(new RegExp(`id="${id}"`, 'g'))?.length, 1, id);
  }
  assert.match(html, /class="build-coach-topbar"[^>]*>[\s\S]{0,220}id="build-coach-goals-btn"/);
  assert.match(html, /id="build-coach-goal-update-banner" class="[^"]*\bhidden\b/);
  assert.match(html, /↩ Undo/);
  assert.match(css, /\.build-coach-thread\s*\{[^}]*flex:\s*1 1 auto;[^}]*min-height:\s*320px/);
  assert.ok(js.includes('Update Character Goals ($0)'));
  assert.ok(js.includes('Cancel'));
  assert.ok(js.includes('goalUpdate'));
  assert.ok(js.includes('undoGoalUpdate'));
  assert.ok(js.includes('coreProfilePatch'));
  assert.ok(js.includes('syncSavedGoalControls'));
  assert.ok(js.includes('build-coach-starters'));
  assert.ok(js.includes('savedBuildLoadSeq'));
  assert.doesNotMatch(html, /\.onrender\.com|\bSquad\b/i);
});

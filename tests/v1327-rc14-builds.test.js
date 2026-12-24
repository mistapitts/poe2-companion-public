'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const isolated = require('./helpers/isolated-env');

const { startMainApp } = require('./helpers/main-app');
const { pobImportTag } = require('./helpers/renderer-page');

// `name` ends up in the code as PoB2 writes it: only as a hash. `namedInXml` is for tools that do write the name.
function pobXml({ name = '', namedInXml = '', level = 80, helmet = 'Old Crown', skill = 'Spark', className = 'Sorceress', ascendClassName = 'Stormweaver' } = {}) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
<Build level="${level}" className="${className}" ascendClassName="${ascendClassName}" mainSocketGroup="1"${namedInXml ? ` characterName="${namedInXml}"` : ''}/>
${pobImportTag(name)}
<Tree activeSpec="1"><Spec title="Default" classId="4" ascendClassId="1" nodes="54447"/></Tree>
<Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" mainActiveSkill="1" slot="Weapon 1"><Gem nameSpec="${skill}" level="16" quality="20" enabled="true"/></Skill></SkillSet></Skills>
<Items activeItemSet="1">
<Item id="1">Rarity: RARE
${helmet}
Iron Crown
--------
Item Level: 70
+50 to maximum Life</Item>
<ItemSet id="1"><Slot name="Helmet" itemId="1"/></ItemSet>
</Items>
<Config/>
</PathOfBuilding2>`;
}
const pobCode = (options) => zlib.deflateSync(Buffer.from(pobXml(options))).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
const savedBuild = (characterName, more = {}) => ({
  characterName, className: 'Sorceress', level: 80, saveRev: 1, parserVersion: 2, pobQuestBuffs: [], importedAt: '2026-12-01T10:00:00.000Z',
  equipped: { Helmet: { name: `${characterName} Crown`, baseType: 'Iron Crown', mods: [] } }, skills: [], ...more,
});
const buildFiles = (app) => fs.readdirSync(path.join(app.userData, 'builds')).sort();

test('RC14 characters whose names look alike as file names never share a build or a memory', async (t) => {
  const app = await startMainApp(t);
  const names = ['Hero', 'Hero_', '_Hero', 'Ярослав', 'Василиса', '엑자일', 'con'];
  for (const [i, characterName] of names.entries()) {
    const saved = await app.invoke('pob:save-build', savedBuild(characterName, { level: 10 + i }));
    assert.equal(saved.ok, true, `${characterName}: ${saved.error}`);
    await app.invoke('pob:save-memory', { characterName, patch: { userNotes: `Notes of ${characterName}` } });
  }
  assert.equal(buildFiles(app).length, names.length * 2, 'RC13 wrote most of these over each other');
  for (const [i, characterName] of names.entries()) {
    const { build } = await app.invoke('pob:load-build', characterName);
    assert.deepEqual([build.characterName, build.level, build.equipped.Helmet.name], [characterName, 10 + i, `${characterName} Crown`]);
    assert.equal((await app.invoke('pob:load-memory', characterName)).userNotes, `Notes of ${characterName}`);
  }
  assert.equal((await app.invoke('pob:load-build', 'HERO')).build.characterName, 'Hero', 'The game ignores upper and lower case');
  assert.equal((await app.invoke('pob:load-build', 'Hero__')).build, null, 'Nobody else gets a similar build');
});

test('RC14 builds that older versions filed under a shared name go back to their owner', async (t) => {
  const app = await startMainApp(t, {
    files: {
      // RC13 stored "Hero_" and "Василиса" under these names.
      'builds/Hero.json': savedBuild('Hero_', { saveRev: 7 }),
      'builds/Hero.memory.json': { characterName: 'Hero_', userNotes: 'Notes of Hero_' },
      'builds/exile.json': savedBuild('Василиса'),
      'builds/Mage.json': savedBuild('Mage'),
      'builds/broken.json': '{ not json',
    },
  });
  for (const name of ['Hero_', 'Василиса', 'Mage']) assert.equal((await app.invoke('pob:load-build', name)).build.characterName, name);
  assert.equal((await app.invoke('pob:load-memory', 'Hero_')).userNotes, 'Notes of Hero_');
  assert.equal((await app.invoke('pob:load-build', 'Hero')).build, null);

  // "Hero" is a different character and gets a file of its own.
  assert.equal((await app.invoke('pob:save-build', savedBuild('Hero', { level: 5 }))).ok, true);
  const { build } = await app.invoke('pob:load-build', 'Hero_');
  assert.deepEqual([build.level, build.saveRev, build.equipped.Helmet.name], [80, 7, 'Hero_ Crown']);
  assert.equal(fs.readFileSync(path.join(app.userData, 'builds', 'broken.json'), 'utf8'), '{ not json', 'Files we cannot read are left alone');
});

test('RC14 moving old files keeps the newest build and never deletes the other one', async (t) => {
  const app = await startMainApp(t, { files: { 'builds/Hero_.json': savedBuild('Hero_') } });
  const [own] = buildFiles(app).filter((f) => f.startsWith('Hero~'));
  const dir = path.join(app.userData, 'builds');
  const put = (file, build, daysAgo) => {
    fs.writeFileSync(path.join(dir, file), JSON.stringify(build));
    const time = new Date(Date.now() - daysAgo * 86400000);
    fs.utimesSync(path.join(dir, file), time, time);
  };
  const restart = () => new app.pobBridge.constructor({ userDataDir: app.userData, winInput: {}, shouldAutoClosePob: () => false });

  put(own, savedBuild('Hero_', { level: 90 }), 1);
  put('Hero.json', savedBuild('Hero_', { level: 60 }), 5);
  assert.equal(restart().loadSavedBuild('Hero_').level, 90);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'Hero.json.bak'), 'utf8')).level, 60);

  put('Hero.json', savedBuild('Hero_', { level: 95 }), 0);
  assert.equal(restart().loadSavedBuild('Hero_').level, 95);
  assert.ok(!fs.existsSync(path.join(dir, 'Hero.json')));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, `${own}.bak`), 'utf8')).level, 90);
});

test('RC14 a build is never saved over a file that holds another character', async (t) => {
  const app = await startMainApp(t);
  await app.invoke('pob:save-build', savedBuild('Hero'));
  const file = path.join(app.userData, 'builds', 'Hero.json');
  const foreign = JSON.stringify(savedBuild('Somebody'));
  fs.writeFileSync(file, foreign); // e.g. copied or synced from another PC
  const refused = await app.invoke('pob:save-build', savedBuild('Hero', { level: 81 }));
  assert.equal(refused.ok, false);
  assert.match(refused.error, /already holds the saved build of Somebody/);
  assert.equal(fs.readFileSync(file, 'utf8'), foreign);

  await app.invoke('pob:save-build', savedBuild('Mage'));
  const renamed = await app.invoke('pob:save-build', { characterName: 'Mage', _atomicPatch: { characterName: 'Hero', league: 'Standard' } });
  assert.deepEqual([renamed.build.characterName, renamed.build.league], ['Mage', 'Standard'], 'A field update cannot move a build to somebody else');
});

test('RC14 a pasted code of another character is not imported until the player decides', async (t) => {
  const app = await startMainApp(t);
  const parse = (code, more = {}) => app.invoke('pob:parse-code', { code: pobCode(code), characterName: 'Hero', ...more });
  const asks = (res) => [res.ok, res.needsIdentityConfirmation, res.importedCharacterText, res.activeCharacterName, res.build];
  await app.invoke('pob:save-build', savedBuild('Hero'));
  await app.invoke('pob:save-build', savedBuild('Mage'));

  // PoB2 only says "this hash". It is the hash of a character with a saved build, or of somebody unknown.
  assert.deepEqual(asks(await parse({ name: 'Mage' })), [false, true, 'Mage', 'Hero', undefined]);
  const stranger = await parse({ name: 'Stranger', level: 91 });
  assert.deepEqual(asks(stranger), [false, true, 'another character (level 91 Stormweaver)', 'Hero', undefined]);
  assert.match(stranger.importedCharacterName, /^Stormweaver #[0-9a-f]{4}$/);
  assert.deepEqual(asks(await parse({ namedInXml: 'Zar&amp;Bob', name: 'Hero' })), [false, true, 'Zar&Bob', 'Hero', undefined], 'A written name counts more than the hash');

  assert.equal((await parse({ name: 'Mage' }, { identityChoice: 'import-name' })).build.characterName, 'Mage');
  assert.equal((await parse({ name: 'Mage' }, { identityChoice: 'active-character' })).build.characterName, 'Hero');
  assert.equal((await parse({ name: 'Hero', level: 20, className: 'Huntress' })).build.characterName, 'Hero', 'The hash is proof enough');
  assert.equal((await parse({ namedInXml: 'HERO' })).build.characterName, 'Hero');
  assert.equal((await parse({ name: 'Mage' }, { characterName: '' })).build.characterName, 'Mage', 'Nobody is active, so there is nothing to mix up');

  // A code planned by hand has no hash. It belongs to the active character unless that is impossible.
  assert.equal((await parse({ level: 80 })).build.characterName, 'Hero');
  assert.equal((await parse({ level: 95 })).build.characterName, 'Hero');
  assert.deepEqual(asks(await parse({ level: 95, className: 'Huntress', ascendClassName: 'None' })), [false, true, 'another character (level 95 Huntress)', 'Hero', undefined]);
  assert.deepEqual(asks(await parse({ level: 7 })), [false, true, 'another character (level 7 Stormweaver)', 'Hero', undefined]);
  assert.equal((await parse({ level: 7 }, { characterName: 'New' })).build.characterName, 'New', 'New has no saved build to protect');
  assert.deepEqual(buildFiles(app), ['Hero.json', 'Mage.json'], 'Reading a code saves nothing');
});

test('RC14 a guided import never replaces the build of the last seen character with one of another character', async (t) => {
  const app = await startMainApp(t);
  const importCopy = async (code) => {
    const count = app.sentTo('overlay:pob-imported').length;
    await app.pobBridge.startGuideSession('Hero');
    app.clipboard.setText(pobCode(code));
    await app.waitFor(() => app.sentTo('overlay:pob-imported').length > count, 'the copied build');
    app.pobBridge.stopGuideSession();
    return app.sentTo('overlay:pob-imported').at(-1);
  };
  await app.invoke('pob:save-build', savedBuild('Hero'));

  // Hero was seen last. The player has moved on to Alt, whom the game log has not named yet.
  const first = await importCopy({ name: 'Alt', level: 7, className: 'Huntress', ascendClassName: 'None' });
  const label = first.build.characterName;
  assert.match(label, /^Huntress #[0-9a-f]{4}$/);
  assert.match(first.message, /This is not Hero, so the saved build of Hero stays as it is/);
  await app.invoke('pob:save-memory', { characterName: label, patch: { notes: ['Alt wants spears'] } });
  assert.equal((await importCopy({ name: 'Alt', level: 9, className: 'Huntress', ascendClassName: 'None' })).build.characterName, label, 'The same character again');
  assert.equal((await importCopy({ level: 3 })).build.characterName, 'Stormweaver (Lvl 3)', 'Without a hash the lower level gives it away');
  assert.deepEqual((await app.invoke('pob:load-build', 'Hero')).build.equipped.Helmet.name, 'Hero Crown', 'RC13 filed all of these under Hero');

  // Now the log names Alt: the build and its memory get the real name.
  const { build } = await app.invoke('pob:load-build', 'Alt');
  assert.deepEqual([build.characterName, build.level], ['Alt', 9]);
  assert.deepEqual((await app.invoke('pob:load-memory', 'Alt')).notes.length, 1);
  assert.equal((await app.invoke('pob:load-build', label)).build, null);
  assert.equal((await importCopy({ name: 'Alt', level: 10, className: 'Huntress' })).build.characterName, 'Alt');
  assert.equal((await app.invoke('pob:load-build', 'Somebody')).build, null, 'Nobody else gets it');
  assert.doesNotMatch((await importCopy({ name: 'Hero', level: 81 })).message, /This is not/);
});

test('RC14 saving a build for another character keeps the target guide that character already has', async (t) => {
  const app = await startMainApp(t);
  await app.invoke('pob:save-build', savedBuild('Mage', { targetBuildInput: 'https://pobb.in/mage', targetBuildLabel: 'Mage guide' }));
  const { build } = await app.invoke('pob:parse-code', { code: pobCode({ name: 'Mage' }), characterName: 'Hero', identityChoice: 'import-name' });
  const saved = await app.invoke('pob:save-build', build);
  assert.deepEqual([saved.build.targetBuildInput, saved.build.targetBuildLabel], ['https://pobb.in/mage', 'Mage guide']);
  assert.equal(saved.build.equipped.Helmet.name, 'Old Crown', 'The new gear is there');
  const removed = await app.invoke('pob:save-build', { ...saved.build, targetBuildInput: '', targetBuildLabel: '' });
  assert.equal(removed.build.targetBuildInput, '', 'The player can still remove a guide');
});

test('RC14 a guided import files the build and its target guide under the character PoB2 names', async (t) => {
  const app = await startMainApp(t);
  await app.invoke('pob:save-build', savedBuild('Mage', { targetBuildInput: 'https://pobb.in/mage', targetBuildLabel: 'Mage guide' }));
  await app.invoke('pob:save-build', savedBuild('Hero', { targetBuildInput: 'https://pobb.in/hero', targetBuildLabel: 'Hero guide' }));

  app.clipboard.setText(pobCode({ name: 'Mage', level: 70 }));
  assert.equal((await app.pobBridge.startGuideSession('Hero')).ok, true);
  await app.sleep(900);
  assert.equal(app.sentTo('overlay:pob-imported').length, 0, 'A code that was copied before the guide opened is not a new export');

  app.clipboard.setText(pobCode({ name: 'Mage', level: 93, helmet: 'New Crown' }));
  await app.waitFor(() => app.sentTo('overlay:pob-imported').length > 0, 'the copied build'); // RC13 never saw a copy
  const [imported] = app.sentTo('overlay:pob-imported');
  assert.equal(imported.build.characterName, 'Mage');
  const mage = (await app.invoke('pob:load-build', 'Mage')).build;
  assert.deepEqual([mage.level, mage.equipped.Helmet.name, mage.targetBuildInput, mage.targetBuildLabel], [93, 'New Crown', 'https://pobb.in/mage', 'Mage guide']);
  const hero = (await app.invoke('pob:load-build', 'Hero')).build;
  assert.deepEqual([hero.level, hero.targetBuildInput, hero.saveRev], [80, 'https://pobb.in/hero', 1 + 1]);
  app.pobBridge.stopGuideSession();
});

test('RC14 copying the same code again during a guided import still counts, and is imported once', async (t) => {
  const app = await startMainApp(t);
  const code = pobCode({ name: 'Hero', level: 88 });
  app.clipboard.setText(code);
  await app.pobBridge.startGuideSession('Hero');
  app.clipboard.setText(code);
  await app.waitFor(() => app.sentTo('overlay:pob-imported').length > 0, 'the copied build');
  await app.sleep(900);
  assert.equal(app.sentTo('overlay:pob-imported').length, 1);
  assert.equal((await app.invoke('pob:load-build', 'Hero')).build.saveRev, 1);
  app.pobBridge.stopGuideSession();
});

test('RC14 quick edits, the league and the target guide survive the update of a build saved by an older version', async (t) => {
  const note = { label: 'Comet', activeSkill: { name: 'Comet' }, slot: 'Helmet', pendingNoteOnly: true, index: null };
  const pasted = { name: 'Pasted Crown', baseType: 'Kamasan Tiara', mods: ['+90 to maximum Life'] };
  const old = savedBuild('Hero', {
    parserVersion: 1, rawXml: pobXml({ name: 'Hero' }), league: 'Hardcore', targetBuildInput: 'https://pobb.in/hero', targetBuildLabel: 'Guide',
    equipped: { Helmet: pasted }, skills: [note], pendingQuickEdits: { gear: { Helmet: pasted }, skills: [note] }, quickSwapPendingReimport: true,
  });
  const app = await startMainApp(t, { files: { 'builds/Hero.json': old } });
  const { build } = await app.invoke('pob:load-build', 'Hero');
  assert.ok(build.parserVersion >= 2);
  assert.equal(build.equipped.Helmet.name, 'Pasted Crown', 'RC13 put the old helmet back');
  assert.deepEqual(build.skills.map((s) => s.activeSkill.name).sort(), ['Comet', 'Spark']);
  assert.deepEqual([build.league, build.targetBuildInput, build.targetBuildLabel, build.quickSwapPendingReimport], ['Hardcore', 'https://pobb.in/hero', 'Guide', true]);
  assert.equal(build.pendingQuickEdits.gear.Helmet.name, 'Pasted Crown');
});

test('RC14 the main skill can still be chosen after a quick skill edit followed by a quick gear edit', async (t) => {
  const note = { label: 'Spark', activeSkill: { name: 'Spark', level: 20 }, supports: [{ name: 'Pierce' }], enabled: true, pendingNoteOnly: true, index: null };
  const app = await startMainApp(t, {
    files: { 'builds/Hero.json': savedBuild('Hero', { rawXml: pobXml({ name: 'Hero' }), skills: [note], pendingQuickEdits: { gear: {}, skills: [note] } }) },
  });
  const { build } = await app.invoke('pob:load-build', 'Hero');
  const saved = await app.invoke('pob:save-build', { ...build, rawXml: pobXml({ name: 'Hero', helmet: 'New Crown' }), _reparseFromRawXml: true, _updatedGearSlot: 'Helmet' });
  assert.equal(saved.ok, true, saved.error);
  assert.equal(saved.build.equipped.Helmet.name, 'New Crown');
  const [spark, ...others] = saved.build.skills;
  assert.deepEqual([others.length, spark.index, spark.pendingNoteOnly, spark.supports[0].name], [0, 1, undefined, 'Pierce'], 'RC13 left only the note, which has no number and cannot be ticked');
});

test('RC14 an answer from the player\'s own agent is kept with its character and never goes back to an older version', async (t) => {
  const app = await startMainApp(t);
  const save = (characterName, answer) => app.invoke('pob:save-memory', { characterName, patch: { upsertFeatureAnswer: { feature: 'upgradeShopper', questionId: 'q_1', answeredAt: '2026-12-20T10:00:00.000Z', ...answer } } });
  const first = await save('Hero', { answer: 'Buy boots', answerRevision: 2, agentName: 'My agent', title: 'Upgrades' });
  assert.deepEqual(first.featureAnswers.upgradeShopper.map((a) => [a.questionId, a.answer, a.answerRevision]), [['q_1', 'Buy boots', 2]]);
  assert.deepEqual(first.featureAnswers.goalTriage, []);

  const late = await save('Hero', { answer: 'Buy a ring', answerRevision: 1 });
  assert.equal(late.featureAnswers.upgradeShopper[0].answer, 'Buy boots');
  const corrected = await save('Hero', { answer: 'Buy gloves', answerRevision: 3 });
  assert.equal(corrected.featureAnswers.upgradeShopper[0].answer, 'Buy gloves');
  await save('Hero', { questionId: 'q_10', answer: 'Another question', answerRevision: 1, answeredAt: '2026-12-21T10:00:00.000Z' });

  // Saving something else from an older copy of the memory keeps the answers.
  await app.invoke('pob:save-memory', { characterName: 'Hero', patch: { userNotes: 'later', featureAnswers: { upgradeShopper: [], goalTriage: [] } } });
  const stored = await app.invoke('pob:load-memory', 'Hero');
  assert.deepEqual(stored.featureAnswers.upgradeShopper.map((a) => a.questionId), ['q_10', 'q_1'], 'Newest first; similar IDs stay separate');
  assert.deepEqual((await app.invoke('pob:load-memory', 'Mage')).featureAnswers.upgradeShopper, [], 'Another character does not see it');

  for (let i = 0; i < 14; i += 1) await save('Hero', { questionId: `q_many_${i}`, answer: `Answer ${i}`, answerRevision: 1, answeredAt: new Date(Date.UTC(2026, 11, 22, i)).toISOString() });
  const many = (await app.invoke('pob:load-memory', 'Hero')).featureAnswers.upgradeShopper;
  assert.deepEqual([many.length, many[0].questionId], [10, 'q_many_13']);
  await assert.rejects(async () => save('Hero', { answer: ' ' }), /needs its question ID and text/);
  await assert.rejects(async () => save('', { answer: 'x' }), /needs the character/);
});

test('RC14 a preference the player withdrew counts again once they repeat it, and re-reading old chat changes nothing', async (t) => {
  const { createLocalHubServer } = require('../hub/server');
  const hub = createLocalHubServer({ dataDir: fs.mkdtempSync(path.join(isolated.root, 'memory-hub-')), watchAnswers: false, tradeClient: {}, currencyClient: {} });
  await new Promise((resolve) => hub.server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { hub.server.closeAllConnections(); hub.server.close(resolve); }));
  let memory = null;
  const chat = [];
  const say = (text) => chat.push({ role: 'user', text, at: new Date().toISOString() });
  const remember = async (messages = chat) => {
    const res = await fetch(`http://127.0.0.1:${hub.server.address().port}/api/build/dream`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ characterName: 'Hero', existingMemory: memory, chatMessages: messages }),
    });
    const { decisions, appliedOps } = await res.json();
    memory = { memorySchemaVersion: 2, decisions };
    await new Promise((resolve) => setTimeout(resolve, 5));
    return { ops: appliedOps.map((op) => op.op), active: decisions.filter((d) => d.status === 'active').map((d) => d.statement) };
  };
  const bow = "Player said: I'm going bow";

  say("I'm going bow");
  assert.deepEqual(await remember(), { ops: ['add'], active: [bow] });
  say('Actually never mind');
  assert.deepEqual(await remember(), { ops: ['retire'], active: [] });
  assert.deepEqual(await remember(), { ops: [], active: [] });
  assert.deepEqual(await remember(chat.slice(0, 1)), { ops: [], active: [] }, 'The old message alone was written before the withdrawal');
  say("I'm going bow");
  assert.deepEqual(await remember(), { ops: ['restate'], active: [bow] });
  assert.deepEqual(await remember(), { ops: [], active: [bow] });
  assert.equal(memory.decisions.length, 1, 'One preference, one record');

  // Withdrawn and repeated between two saves.
  say('Actually never mind');
  say("I'm going bow");
  assert.deepEqual(await remember(), { ops: [], active: [bow] });

  // The words that replace something also name the thing they replace.
  say("I'm going spear instead of bow");
  const spear = "Player said: I'm going spear instead of bow";
  assert.deepEqual((await remember()).active, [spear]);
  assert.deepEqual(await remember(), { ops: [], active: [spear] });
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
require('./helpers/isolated-env');

const { Pob2HeadlessEngine, encodeXmlToPobCode } = require('../overlay/pob-engine');
const { resolvePobInputToXml, parsePobXml } = require('../hub/pob-parser');
const { createLocalHubServer } = require('../hub/server');

const SAMPLE_POB2_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="45" className="Huntress" ascendClassName="Amazon" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="5" ascendClassId="1" nodes="50459,54447,44683,32257,26725,40990,27108"><URL/></Spec>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" set1="true" set2="true" label="Lightning Spear" mainActiveSkill="1">
        <Gem nameSpec="Lightning Spear" gemId="Metadata/Items/Gems/SkillGemLightningSpear" skillId="LightningSpearPlayer" level="11" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
</PathOfBuilding2>`;

test('Public Build Advisor 2.0: rawXml round-trip, /api/build/chat (Local Agent Inbox) & /api/build/dream', async () => {
  const parsed = parsePobXml(SAMPLE_POB2_XML, { characterNameHint: 'PubExile' });
  assert.ok(parsed.rawXml);
  const code = encodeXmlToPobCode(parsed.rawXml);
  assert.ok((await resolvePobInputToXml(code)).includes('LightningSpearPlayer'));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-ba2-'));
  const settingsPath = path.join(tmpDir, 'settings.json');
  const inboxDir = path.join(tmpDir, 'inbox');
  fs.writeFileSync(settingsPath, JSON.stringify({ aiMode: 'agent-inbox', agentInboxDir: inboxDir }));

  const { server } = createLocalHubServer({ dataDir: tmpDir, watchAnswers: false });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const cleanBuild = { ...parsed };
    delete cleanBuild.rawXml;
    const chatRes = await fetch(`${baseUrl}/api/build/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ build: cleanBuild, question: 'Best support gems for Lightning Spear?' }),
    }).then((r) => r.json());
    assert.equal(chatRes.ok, true);
    assert.equal(chatRes.modelLabel, 'Local Agent Inbox');

    const dreamRes = await fetch(`${baseUrl}/api/build/dream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ existingNotes: ['Likes fast mapping'], chatMessages: [{ role: 'user', text: 'Focus on shock' }] }),
    }).then((r) => r.json());
    assert.equal(dreamRes.ok, true);
    assert.ok(dreamRes.dreamNotes.length >= 2);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const engine = new Pob2HeadlessEngine();
  assert.equal(typeof engine.getAvailability().available, 'boolean');
});

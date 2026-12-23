const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
require('./helpers/isolated-env');

const { parsePoe2Item, isLikelyPoeItem, normalizeRawPoeItemText } = require('../hub/item-parser');
const { looksLikePobCode, resolvePobInputToXml, parsePobXml, analyzeBuild } = require('../hub/pob-parser');
const { WindowsInputBridge } = require('../overlay/win-input');

test('v1.3.3 Item Parser: handles Ritual leading Cost lines & "You cannot use this item" section shift', () => {
  const ritualUnusableRare = [
    'Cost: 2,450 Tribute',
    'Item Class: Body Armours',
    'Rarity: Rare',
    'You cannot use this item. Its stats will be ignored',
    '--------',
    'Spirit Wrap',
    'Vile Robe',
    '--------',
    'Item Level: 78',
    '--------',
    '+64 to maximum Life',
    '+42% to Lightning Resistance',
    '--------',
    'Click to Defer',
  ].join('\n');

  assert.ok(normalizeRawPoeItemText(ritualUnusableRare).startsWith('Item Class: Body Armours'));
  assert.equal(isLikelyPoeItem(ritualUnusableRare), true);
  const parsed = parsePoe2Item(ritualUnusableRare);
  assert.ok(parsed);
  assert.equal(parsed.name, 'Spirit Wrap');
  assert.equal(parsed.baseType, 'Vile Robe');
  assert.equal(parsed.mods.length, 2);
  assert.equal(isLikelyPoeItem('Hey check this:\nItem Class: Rings\nRarity: Rare\nFoo\nRuby Ring'), false);
});

test('v1.3.3 PoB2 Code Prefilter & Decoder: accepts eA/wrapped codes and Maxroll/pobb.in/pob.codes links', async () => {
  const sampleXml = '<PathOfBuilding2><Build level="77" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="1"/></PathOfBuilding2>';
  const def = zlib.deflateSync(Buffer.from(sampleXml, 'utf8'), { level: 1 });
  const rawB64 = def.toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
  const wrapped = rawB64.slice(0, 25) + '\n' + rawB64.slice(25);

  assert.equal(looksLikePobCode(rawB64), true);
  assert.equal(looksLikePobCode(wrapped), true);
  const rawDef = zlib.deflateRawSync(Buffer.from(sampleXml, 'utf8')).toString('base64url');
  assert.equal(looksLikePobCode(rawDef), true);
  assert.equal(looksLikePobCode('https://pobb.in/Ab12'), true);
  assert.equal(looksLikePobCode('https://maxroll.gg/poe2/pob/abc12345'), true);
  assert.equal(looksLikePobCode('https://pob.codes/b/xyz9876'), true);
  assert.equal(looksLikePobCode('https://poe.ninja/poe2/pob/9a8b7c'), true);
  const decoded = await resolvePobInputToXml(wrapped);
  assert.ok(decoded && decoded.includes('<PathOfBuilding2>'));
});

test('v1.3.3 PoB2 XML Parser & UI Harness: active SkillSet/Spec, Charms/Jewels, Guide Arrow & SendInput Helper', async () => {
  const xml = `
    <PathOfBuilding2>
      <Build level="65" className="Huntress" ascendClassName="Amazon" mainSocketGroup="1">
        <PlayerStat stat="Life" value="1400"/><PlayerStat stat="Spirit" value="60"/>
      </Build>
      <Tree activeSpec="2"><Spec nodes="1"/><Spec treeVersion="1_0" nodes="10,20"><Socket nodeId="20" itemId="0"/></Spec></Tree>
      <Skills activeSkillSet="2"><SkillSet id="1"><Skill enabled="true"><Gem nameSpec="Old"/></Skill></SkillSet><SkillSet id="2"><Skill enabled="true"><Gem nameSpec="Lightning Spear" level="16"/></Skill></SkillSet></Skills>
    </PathOfBuilding2>`;
  const build = parsePobXml(xml);
  assert.equal(build.mainSkillName, 'Lightning Spear');
  assert.deepEqual(build.emptyJewelSockets, ['20']);
  const analysis = analyzeBuild(build);
  assert.ok(analysis.bottlenecks.some((b) => /Empty Allocated Jewel Socket/i.test(b.title)));
  assert.ok(analysis.bottlenecks.some((b) => /No Charms Equipped/i.test(b.title)));

  const guideHtml = fs.readFileSync(path.join(__dirname, '..', 'overlay', 'pob-guide.html'), 'utf8');
  assert.match(guideHtml, /Click "Next Step" below when done/);
  assert.match(guideHtml, /Import Copied Build/);

  const workerLua = fs.readFileSync(path.join(__dirname, '..', 'overlay', 'pob-headless', 'pob_worker.lua'), 'utf8');
  assert.match(workerLua, /buildMechanicProfile/);
  assert.match(workerLua, /CHARGE_LOOP_GAP/);
  assert.match(workerLua, /synergySupports/);

  // Verify clipboard sequence bridge cleanly via mocked helper process (never touches live desktop clipboard!)
  const { EventEmitter } = require('events');
  const fakeProc = new EventEmitter();
  fakeProc.stdout = new EventEmitter();
  fakeProc.stdin = {
    on() {},
    write(line) {
      const [id, cmd] = String(line).trim().split('|');
      if (cmd === 'CLIP_SEQ') {
        setImmediate(() => fakeProc.stdout.emit('data', Buffer.from(`OK|${id}|4242\n`, 'utf8')));
      }
    },
  };
  fakeProc.kill = () => {};
  const winInput = new WindowsInputBridge({
    spawnImpl: () => fakeProc,
    resolveNativeHelperPathImpl: () => 'C:\\fake\\poe2-win-helper.exe',
  });
  winInput.start();
  try {
    const seq = await winInput.getClipboardSequenceNumber();
    assert.equal(seq, 4242);
  } finally {
    winInput.stop();
  }
});

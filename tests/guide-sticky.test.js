const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const guideSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'guide.js'), 'utf8');
const sandbox = { window: {} };
vm.runInNewContext(guideSrc, sandbox);
const { resolveSmartZoneView } = sandbox.window.POE2_GUIDE;

const allZones = JSON.parse(fs.readFileSync(path.join(ROOT, 'kb', 'campaign_zones.json'), 'utf8')).zones;
const byName = (name) => allZones.find((z) => z.name.toLowerCase() === name.toLowerCase());

test('Current Quest sticks when returning to Town or earlier zones after manually advancing (or visiting further)', () => {
  const town = byName('Clearfell Encampment');
  const redVale = byName('The Red Vale');
  const huntingGrounds = byName('The Hunting Grounds');
  assert.ok(town && redVale && huntingGrounds);

  const charProgress = {
    visitedZones: ['Clearfell Encampment', 'The Grelwood', 'The Red Vale'],
    manualStepOrder: huntingGrounds.stepOrder,
  };

  const inRedVale = resolveSmartZoneView({ guide: redVale, allZones, charProgress });
  assert.equal(inRedVale.stageOverride, null);
  assert.equal(inRedVale.isRevisitingEarlier, true);
  assert.equal(inRedVale.activeCampaignStep.name, 'The Hunting Grounds');

  const inTown = resolveSmartZoneView({ guide: town, allZones, charProgress });
  assert.equal(inTown.stageOverride, null);
  assert.equal(inTown.isRevisitingEarlier, true);
  assert.equal(inTown.activeCampaignStep.name, 'The Hunting Grounds');
});

test('Current Quest sticks even when stepping just 1 zone backward without manual override', () => {
  const redVale = byName('The Red Vale');
  const grimTangle = byName('The Grim Tangle');
  assert.ok(redVale && grimTangle);

  const charProgress = {
    visitedZones: ['Clearfell Encampment', 'The Grelwood', 'The Red Vale', 'The Grim Tangle'],
    manualStepOrder: null,
  };

  const inRedVale = resolveSmartZoneView({ guide: redVale, allZones, charProgress });
  assert.equal(inRedVale.isRevisitingEarlier, true);
  assert.equal(inRedVale.activeCampaignStep.name, 'The Grim Tangle');

  const inGrim = resolveSmartZoneView({ guide: grimTangle, allZones, charProgress });
  assert.equal(inGrim.isRevisitingEarlier, false);
  assert.equal(inGrim.activeCampaignStep.name, 'The Grim Tangle');
});

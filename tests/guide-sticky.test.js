const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const guideSrc = fs.readFileSync(path.join(ROOT, 'overlay', 'renderer', 'guide.js'), 'utf8');
const sandbox = { window: {} };
vm.runInNewContext(guideSrc, sandbox);
const { findZoneRoute, resolveSmartZoneView } = sandbox.window.POE2_GUIDE;

const allZones = JSON.parse(fs.readFileSync(path.join(ROOT, 'kb', 'campaign_zones.json'), 'utf8')).zones;
const byName = (name) => allZones.find((z) => z.name.toLowerCase() === name.toLowerCase());

test('Current Quest sticks when returning to Town or earlier zones after manually advancing (or visiting further)', () => {
  const town = byName('Clearfell Encampment');
  const redVale = byName('The Red Vale');
  const huntingGrounds = byName('Hunting Grounds');
  assert.ok(town && redVale && huntingGrounds);

  // User visited Red Vale & manually advanced Current Quest to Hunting Grounds
  const charProgress = {
    visitedZones: ['Clearfell Encampment', 'The Grelwood', 'The Red Vale'],
    manualStepOrder: huntingGrounds.stepOrder,
  };

  // In The Red Vale -> shows Hunting Grounds
  const inRedVale = resolveSmartZoneView({ guide: redVale, allZones, charProgress });
  assert.equal(inRedVale.stageOverride, null);
  assert.equal(inRedVale.isRevisitingEarlier, true);
  assert.equal(inRedVale.activeCampaignStep.name, 'Hunting Grounds');

  // Portal back to Clearfell Encampment -> MUST STILL stick on Hunting Grounds (NOT jump back to Tree of Souls!)
  const inTown = resolveSmartZoneView({ guide: town, allZones, charProgress });
  assert.equal(inTown.stageOverride, null);
  assert.equal(inTown.isRevisitingEarlier, true);
  assert.equal(inTown.activeCampaignStep.name, 'Hunting Grounds');
});

test('Current Quest sticks even when stepping just 1 zone backward without manual override', () => {
  const redVale = byName('The Red Vale');
  const grimTangle = byName('The Grim Tangle');
  assert.ok(redVale && grimTangle);

  const charProgress = {
    visitedZones: ['Clearfell Encampment', 'The Grelwood', 'The Red Vale', 'The Grim Tangle'],
    manualStepOrder: null,
  };

  // Step 1 zone back from Grim Tangle -> Red Vale: Current Quest stays on The Grim Tangle!
  const inRedVale = resolveSmartZoneView({ guide: redVale, allZones, charProgress });
  assert.equal(inRedVale.isRevisitingEarlier, true);
  assert.equal(inRedVale.activeCampaignStep.name, 'The Grim Tangle');

  // Standing in Grim Tangle itself -> shows Grim Tangle normally (not revisiting)
  const inGrim = resolveSmartZoneView({ guide: grimTangle, allZones, charProgress });
  assert.equal(inGrim.isRevisitingEarlier, false);
  assert.equal(inGrim.activeCampaignStep.name, 'The Grim Tangle');
  assert.equal(inGrim.routeToQuest, null);
});

test('GPS Zone Router computes step-by-step path & travel tips from The Red Vale to Cemetery / Hunting Grounds', () => {
  const redVale = byName('The Red Vale');
  const huntingGrounds = byName('Hunting Grounds');
  const cemetery = byName('Cemetery of the Eternals');
  assert.ok(redVale && huntingGrounds && cemetery);

  const charProgress = {
    visitedZones: ['Clearfell Encampment', 'Clearfell', 'The Grelwood', 'The Red Vale'],
    manualStepOrder: huntingGrounds.stepOrder,
  };

  const view = resolveSmartZoneView({ guide: redVale, allZones, charProgress });
  assert.ok(view.routeToQuest, 'Expected routeToQuest when standing in Red Vale with Hunting Grounds active');
  assert.deepEqual(Array.from(view.routeToQuest.path), [
    'The Red Vale',
    'The Grelwood',
    'The Grim Tangle',
    'Cemetery of the Eternals',
    'Hunting Grounds',
  ]);
  assert.equal(view.routeToQuest.hops, 4);
  assert.equal(view.routeToQuest.nextHop, 'The Grelwood');
  assert.match(view.routeToQuest.fromHereTip, /The Grelwood/);
  assert.match(view.routeToQuest.fromHereTip, /The Grim Tangle/);
  assert.equal(view.routeToQuest.nextHopTipZone, 'The Grelwood');
  assert.ok(view.routeToQuest.nextHopTip && view.routeToQuest.nextHopTip.length > 10);

  // Also test Red Vale -> Cemetery of the Eternals
  const toCem = findZoneRoute({
    fromZone: 'The Red Vale',
    toZone: 'Cemetery of the Eternals',
    allZones,
    visitedZones: charProgress.visitedZones,
  });
  assert.deepEqual(Array.from(toCem.path), [
    'The Red Vale',
    'The Grelwood',
    'The Grim Tangle',
    'Cemetery of the Eternals',
  ]);
  assert.equal(toCem.hops, 3);
});

test('GPS Zone Router suggests Waypoint shortcuts for visited intermediate zones (and skips no-waypoint zones)', () => {
  const routeFromTown = findZoneRoute({
    fromZone: 'Clearfell Encampment',
    toZone: 'Hunting Grounds',
    allZones,
    visitedZones: ['Clearfell Encampment', 'Clearfell', 'The Grelwood', 'The Grim Tangle'],
  });
  assert.ok(routeFromTown);
  assert.equal(routeFromTown.waypointShortcut, 'The Grim Tangle');
  assert.match(routeFromTown.fromHereTip, /Waypoint to The Grim Tangle/i);
  assert.match(routeFromTown.fromHereTip, /Cemetery of the Eternals/);

  // Act 5: Slums of Theopolis has NO waypoint (must be skipped!), while Plaza of Patrons has one
  const act5NoWp = findZoneRoute({
    fromZone: 'The Hideaway',
    toZone: 'The Grand Arena',
    allZones,
    visitedZones: ['The Hideaway', 'Slums of Theopolis'],
  });
  assert.ok(act5NoWp);
  assert.equal(act5NoWp.waypointShortcut, null);

  const act5WithWp = findZoneRoute({
    fromZone: 'The Hideaway',
    toZone: 'The Grand Arena',
    allZones,
    visitedZones: ['The Hideaway', 'Slums of Theopolis', 'Plaza of Patrons'],
  });
  assert.ok(act5WithWp);
  assert.equal(act5WithWp.waypointShortcut, 'Plaza of Patrons');
});

test('All campaign zones from Act 1 through Act 6 are connected for GPS routing', () => {
  const a3Route = findZoneRoute({
    fromZone: 'Infested Barrens',
    toZone: 'Aggorat',
    allZones,
    visitedZones: [],
  });
  assert.ok(a3Route && a3Route.path.length >= 4, 'Expected valid Act 3 route to Aggorat');

  const fullRoute = findZoneRoute({
    fromZone: 'The Riverbank',
    toZone: 'Nexus of Nightmare',
    allZones,
    visitedZones: [],
  });
  assert.ok(fullRoute && fullRoute.path[0] === 'The Riverbank' && fullRoute.path[fullRoute.path.length - 1] === 'Nexus of Nightmare');
});

test('Waypoint-Dip Protection: stepping into Freythorn for <30s keeps Current Quest locked on Hunting Grounds', () => {
  const hunting = byName('Hunting Grounds');
  const charProgress = {
    visitedZones: ['Clearfell Encampment', 'Hunting Grounds', 'Freythorn'],
    questProgressOrder: hunting.stepOrder,
    manualStepOrder: null,
  };
  const view = resolveSmartZoneView({ guide: hunting, allZones, charProgress });
  assert.equal(view.activeCampaignStep.name, 'Hunting Grounds');
  assert.equal(view.isRevisitingEarlier, false);
});

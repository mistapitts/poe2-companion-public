// The level of a character never goes down. A lower one later in the game's log belongs to a new character that has the
// name of an earlier one, and the progress saved under that name is not its own.

const { isVerisiumScopeOf } = require('./login-credits');
const { getVerisiumScopeKey, mergeEntryStatus, VERISIUM_CATALOG } = require('./verisium-tracker');

const MAX_LEVELS = 60;
const MAX_ARCHIVED = 5;

const keyOf = (name) => String(name || '').trim().toLowerCase();
const entryOf = (map, key) => (map && Object.hasOwn(map, key) ? map[key] : undefined);

/** Where each character stood when the log mentioned it last: { level, at } by name. With `isAtLogin` it got there later than `at`. */
function readLastLevels({ characterLevels = {}, autoCharacter, creditsBefore }) {
  const key = keyOf(autoCharacter?.name);
  if (!key || !(autoCharacter.level > 0) || entryOf(characterLevels, key)) return characterLevels;
  // Settings of earlier versions hold the level of the character that was played last, and at most when its login began.
  return { ...characterLevels, [key]: { level: autoCharacter.level, at: creditsBefore?.name === key ? creditsBefore.at || '' : '', isAtLogin: true } };
}

/**
 * The part of the config that changes when the log shows a character with its level. `now` is the time in the log. With
 * `startedOver` the progress of the earlier character of that name is set aside and no longer counts. `lastSeen` is then
 * when the log mentioned that one last, or ''. `levels` are all level-ups the log has shown since the last call: a new
 * character that was played while the app was closed can be past the level of the earlier one by now.
 */
function noteCharacterLevel(config, { name, level, initial = false, levels: seen = [], takeRetiredCredits, currentLeague }, now = '') {
  const key = keyOf(name);
  if (!key || !(level > 0)) return { startedOver: false, patch: {} };
  const levels = readLastLevels(config);
  const last = entryOf(levels, key);
  // Without a time, only what happens right now is certain to be later.
  const isLater = !last || (last.at && now ? now > last.at || (!initial && now === last.at && level > last.level) : !initial);
  // Its level is kept all the same, because another one is on screen from now on.
  if (!isLater) return { startedOver: false, patch: levels === config.characterLevels ? {} : { characterLevels: levels } };
  const others = Object.entries(levels).filter(([other]) => other !== key);
  const patch = { characterLevels: Object.fromEntries([...others, [key, { level, at: now }]].slice(-MAX_LEVELS)) };
  // The clock of the PC can go back, so what stands before the last level-up in the log is not later than it, whatever its time says.
  const sinceLast = seen.slice(seen.findIndex((levelUp) => levelUp.level === last?.level && levelUp.at === last.at) + 1);
  // The level-ups since a login are also those that led to the last level.
  const restart = last?.at && !last.isAtLogin && sinceLast.find((entry) => entry.level < last.level && entry.at > last.at);
  const wasLower = level < last?.level || restart;
  if (!wasLower) return { startedOver: false, patch };

  const scopes = Object.entries(config.verisiumProgressByScope || {});
  const isOld = ([scopeKey]) => isVerisiumScopeOf(scopeKey, key);
  const kept = scopes.filter((entry) => !isOld(entry));
  // The finds of the oldest versions belong to no name and count as long as nobody has finds of their own.
  if (!kept.length && Object.keys(config.verisiumProgress || {}).length) kept.push([getVerisiumScopeKey('', key), {}]);
  const legacyOwner = config.legacyVaultOwner === getVerisiumScopeKey('', key).split('|').pop();
  const { v_a4_vault: legacyVault, ...otherLegacy } = config.verisiumProgress || {};
  const archived = { name: key, level: last.level, until: now, progress: entryOf(config.characterProgress, key) || null, verisium: Object.fromEntries(scopes.filter(isOld)) };
  if (legacyOwner && legacyVault) archived.legacyVault = legacyVault;
  const retired = takeRetiredCredits?.(restart || sinceLast.find(entry => entry.level < last.level));
  if (retired?.visits.length || retired?.events.length) {
    const progress = archived.progress || {};
    const checked = new Set(progress.checkedRewards);
    const sources = { ...progress.rewardSources };
    const pieces = new Set(progress.pieceOrder);
    const dialogue = new Set(progress.completedDialogueZones);
    const { zones } = require('../kb/campaign_zones.json');
    for (const event of retired.events) {
      if (event.rewardId && !checked.has(event.rewardId) && !progress.uncheckedRewards?.includes(event.rewardId)) {
        checked.add(event.rewardId);
        sources[event.rewardId] = 'clientlog';
      }
      if (event.completedZone) {
        dialogue.add(event.completedZone);
        const zone = zones.find(z => z.name === event.completedZone);
        for (const drop of zone?.questDrops || []) {
          if (drop.completedByZone !== zone.name || !drop.checkId?.startsWith('pickup_weapon_piece_')) continue;
          pieces.delete(drop.checkId);
          pieces.add(drop.checkId);
        }
      }
      if (event.id && event.status) {
        const scope = getVerisiumScopeKey(currentLeague?.() || 'Conquerors of Wraeclast', key);
        const records = archived.verisium[scope] = { ...archived.verisium[scope] };
        const ids = event.regionComplete ? VERISIUM_CATALOG.filter(row => row.act === event.act && row.kind === 'runestone')
          .map(row => row.id) : [event.id];
        for (const id of ids) mergeEntryStatus(records, id, { status: event.status, source: 'clientlog', evidence: event.evidence });
      }
    }
    archived.progress = {
      ...progress,
      visitedZones: [...new Set([...(progress.visitedZones || []), ...retired.visits].reverse())].reverse(),
      completedDialogueZones: [...dialogue],
      checkedRewards: [...checked],
      rewardSources: sources,
      ...(pieces.size && { pieceOrder: [...pieces] }),
    };
  }
  return {
    startedOver: true,
    // Imports after the old level-up can still belong to the old character.
    lastSeen: restart && restart.since > last.at ? restart.since : restart?.at || last.at,
    patch: {
      ...patch,
      characterProgress: { [key]: null },
      ...(legacyOwner && { legacyVaultOwner: null, verisiumProgress: otherLegacy }),
      verisiumProgressByScope: Object.fromEntries(kept),
      creditsBefore: config.creditsBefore?.name === key ? null : config.creditsBefore,
      creditsTaken: Object.fromEntries(Object.entries(config.creditsTaken || {}).filter(([other]) => other !== key)),
      archivedProgress: [...(config.archivedProgress || []), archived].slice(-MAX_ARCHIVED),
    },
  };
}

module.exports = { noteCharacterLevel };

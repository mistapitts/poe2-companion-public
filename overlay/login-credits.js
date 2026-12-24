// In a party the log can name a friend before it names the player. Whatever the log credited to that name
// since the login is moved to the player once it turns out who that is, and back again if that was the
// mistake. Entries made by hand, or that came from PoB2 or the tome, stay.
//
// The config holds `creditsBefore`, what the character that is named now had before, and `creditsTaken`, what was
// taken back, per name. Nothing says for certain which of two names was the mistake, so a name keeps its entry until
// the log calls it the player again, even in a later login, or shows that it is somebody else's.

const { STATUS_RANK, mergeEntryStatus, getVerisiumScopeKey, readVerisiumScope } = require('./verisium-tracker');

const MAX_TAKEN = 12;

/** Only what was stored under a name: a character can be called "Constructor". */
const entryOf = (map, name) => (map && Object.hasOwn(map, name) ? map[name] : undefined);
const rankOf = (record) => STATUS_RANK[record?.status] ?? 0;
const isFromLog = (record) => record?.source === 'clientlog';
const withoutLogRecords = (records, before = {}) => Object.fromEntries(Object.entries(records || {})
  .filter(([, record]) => !isFromLog(record)).map(([id, record]) => {
    if (!isFromLog(record?.expedition)) return [id, record];
    const { expedition, ...manual } = record;
    const prior = before[id]?.expedition || (before[id]?.status === 'expedition' && before[id]);
    return [id, prior ? { ...manual, expedition: prior } : manual];
  }));
const verisiumOwner = (scopeKey) => scopeKey.split('|').pop();
const isVerisiumScopeOf = (scopeKey, name) => verisiumOwner(scopeKey) === verisiumOwner(getVerisiumScopeKey('', name));

const scopeKeyFor = (scopeKey, name) => `${scopeKey.slice(0, scopeKey.lastIndexOf('|'))}|${verisiumOwner(getVerisiumScopeKey('', name))}`;

/** What `name` has. `at` is the time in the log, which tells one login from another. */
function rememberProgress(config, name, at) {
  const key = String(name).trim().toLowerCase();
  const byScope = config.verisiumProgressByScope || {};
  const verisium = {};
  for (const scopeKey of Object.keys(byScope).map((anyKey) => scopeKeyFor(anyKey, name))) {
    const records = readVerisiumScope(config, scopeKey); // older versions may have stored them under another key
    if (byScope[scopeKey] || Object.keys(records).length) verisium[scopeKey] = records;
  }
  // The first scoped write can copy legacy progress into a new league.
  const scope = getVerisiumScopeKey('', name);
  const inherited = !Object.keys(byScope).length ? readVerisiumScope(config, scope)
    : config.legacyVaultOwner === verisiumOwner(scope) && config.verisiumProgress?.v_a4_vault
      ? { v_a4_vault: config.verisiumProgress.v_a4_vault } : {};
  return { name: key, at, progress: entryOf(config.characterProgress, key) || null, verisium,
    ...(Object.keys(inherited).length && { inherited }) };
}

const isFromLogin = (remembered, { since, until = '\uffff' }) => remembered?.at >= since && remembered.at <= until;

function progressWithoutCredits(now, before) {
  const had = new Set(before?.checkedRewards || []);
  const checkedRewards = (now.checkedRewards || []).filter((id) => had.has(id) || now.rewardSources?.[id] !== 'clientlog');
  const next = {
    ...now,
    checkedRewards,
    uncheckedRewards: [...new Set([...(now.uncheckedRewards || []),
      ...(before?.uncheckedRewards || []).filter(id => !checkedRewards.includes(id))])],
    ...(before?.pickupCorrections && { pickupCorrections: { ...before.pickupCorrections, ...now.pickupCorrections } }),
    pieceOrder: before?.pieceOrder,
    arrivedAfterIslands: before?.arrivedAfterIslands,
    arrivalBeforeCorrection: before?.arrivalBeforeCorrection,
    rewardSources: Object.fromEntries(Object.entries(now.rewardSources || {}).filter(([id]) => checkedRewards.includes(id))),
    visitedZones: before?.visitedZones || [],
    completedDialogueZones: before?.completedDialogueZones || [],
    questProgressOrder: before?.questProgressOrder,
  };
  const isEmpty = !before && !checkedRewards.length && !next.uncheckedRewards?.length && !next.manualStepOrder;
  return isEmpty ? null : next;
}

/**
 * The part of the config that changes when the log shows who else is around, or null. `player` is given when the
 * login is over already: all of it can have been written while the app was closed.
 */
function takeBackCredits(config, { otherPlayers, player, ...login }) {
  const edits = config.guideAssignment;
  if (edits?.owner && otherPlayers.includes(edits.owner) && edits.session === config.guideSession) {
    // Undo just the fields assigned from the queue. Other manual records and
    // the friend's own progress must survive both correction and later restarts.
    const { owner, before, ...pending } = edits;
    const prior = before.progress;
    const progress = { ...config.characterProgress[owner] };
    for (const { patch, moves } of pending.actions) {
      if (moves) {
        for (const key of ['manualStepOrder', 'questProgressOrder', 'stepsMarkedDone', 'optionalDetour', 'detourOrder', 'detours']) progress[key] = prior?.[key];
      } else if (patch?.manualToggle) {
        const id = patch.manualToggle.rewardId;
        for (const key of ['checkedRewards', 'uncheckedRewards']) {
          progress[key] = (progress[key] || []).filter((value) => value !== id);
          if (prior?.[key]?.includes(id)) progress[key].push(id);
        }
        progress.pickupCorrections = { ...progress.pickupCorrections };
        if (Object.hasOwn(prior?.pickupCorrections || {}, id)) progress.pickupCorrections[id] = prior.pickupCorrections[id];
        else delete progress.pickupCorrections[id];
        if (!Object.keys(progress.pickupCorrections).length) delete progress.pickupCorrections;
        progress.rewardSources = { ...progress.rewardSources };
        if (prior?.rewardSources?.[id]) progress.rewardSources[id] = prior.rewardSources[id];
        else delete progress.rewardSources[id];
      }
    }
    const scopes = { ...config.verisiumProgressByScope };
    for (const [scope, records] of Object.entries(before.scopes)) {
      const restored = { ...scopes[scope] };
      for (const [id, previous] of Object.entries(records)) {
        if (previous) restored[id] = previous;
        else delete restored[id];
      }
      scopes[scope] = restored;
    }
    const waiting = config.guideEdits;
    if (waiting?.session === pending.session) pending.actions = [...pending.actions, ...waiting.actions];
    const reverted = { characterProgress: { [owner]: progress }, verisiumProgressByScope: scopes, guideEdits: pending, guideAssignment: null };
    const credits = takeBackCredits({ ...config, ...reverted, characterProgress: { ...config.characterProgress, [owner]: progress } },
      { otherPlayers, player, ...login });
    return { ...reverted, ...credits };
  }
  const remembered = config.creditsBefore;
  if (!remembered || !otherPlayers.includes(remembered.name) || !isFromLogin(remembered, login)) return null;
  const now = entryOf(config.characterProgress, remembered.name);
  const verisiumProgressByScope = {};
  for (const [scopeKey, records] of Object.entries(config.verisiumProgressByScope || {})) {
    if (!isVerisiumScopeOf(scopeKey, remembered.name)) {
      verisiumProgressByScope[scopeKey] = records;
      continue;
    }
    const before = remembered.verisium[scopeKey] || remembered.inherited;
    const kept = withoutLogRecords(records, before);
    for (const [id, record] of Object.entries(before || {})) if (!kept[id] && isFromLog(records[id])) kept[id] = record;
    if (before || Object.keys(kept).length) verisiumProgressByScope[scopeKey] = kept;
  }
  const owner = String(player || '').trim().toLowerCase();
  const taken = { before: remembered, had: rememberProgress(config, remembered.name, remembered.at), ...(owner ? { movedTo: owner } : {}) };
  const moved = owner ? addCredits({ ...config, verisiumProgressByScope }, owner, [creditsForOwner(taken, owner)]) : { verisiumProgressByScope };
  return {
    ...moved,
    characterProgress: { ...moved.characterProgress, ...(now ? { [remembered.name]: progressWithoutCredits(now, remembered.progress) } : {}) },
    creditsBefore: null,
    creditsTaken: Object.fromEntries([
      ...Object.entries(config.creditsTaken || {}).filter(([name]) => name !== remembered.name),
      [remembered.name, taken],
    ].slice(-MAX_TAKEN)),
  };
}

/** The part of the config that changes when a login is over. `strangers` were seen to join or leave the area. */
function endLogin(config, strangers) {
  const kept = Object.entries(config.creditsTaken || {}).filter(([name]) => !strangers.includes(name));
  return { creditsBefore: null, creditsTaken: Object.fromEntries(kept.map(([name, { before, ...taken }]) => [name, taken])) };
}

/**
 * The part of the config that changes when it turns out, after their login, that credits were moved to a stranger, or
 * null. The name they were taken from may never appear in the log again, for example at level 100.
 */
function returnCredits(config, { strangers, until }) {
  const taken = Object.entries(config.creditsTaken || {});
  const isMistaken = ([name, { before, movedTo }]) => strangers.includes(movedTo) && !strangers.includes(name) && !(before?.at > until);
  if (!taken.some(isMistaken)) return null;
  const next = { characterProgress: {}, verisiumProgressByScope: config.verisiumProgressByScope };
  for (const [name, { had }] of taken.filter(isMistaken)) {
    const { characterProgress, verisiumProgressByScope } = addCredits({ ...config, ...next, characterProgress: config.characterProgress }, name, [had]);
    Object.assign(next.characterProgress, characterProgress);
    next.verisiumProgressByScope = verisiumProgressByScope;
  }
  return { ...next, creditsTaken: Object.fromEntries(taken.filter((entry) => !isMistaken(entry))) };
}

const union = (...lists) => [...new Set(lists.flatMap((list) => list || []))];

/** What `had` holds, plus what the player changed by hand since. */
function mergeProgress(had, now) {
  if (!had || !now) return had || now;
  const uncheckedRewards = union(now.uncheckedRewards, had.uncheckedRewards).filter((id) => !now.checkedRewards?.includes(id));
  return {
    ...had,
    ...now,
    uncheckedRewards,
    checkedRewards: union(had.checkedRewards, now.checkedRewards).filter((id) => !uncheckedRewards.includes(id)),
    rewardSources: { ...had.rewardSources, ...now.rewardSources },
    visitedZones: union(now.visitedZones, had.visitedZones),
    completedDialogueZones: union(now.completedDialogueZones, had.completedDialogueZones),
    questProgressOrder: Math.max(had.questProgressOrder || 0, now.questProgressOrder || 0) || undefined,
  };
}

/** What the log credited to a name in this login, as if `owner` had earned it: everything in one login is one player's. */
function creditsForOwner({ before, had }, owner) {
  const older = [before, before.returned].filter(Boolean);
  const added = (field) => (had.progress?.[field] || []).filter((entry) => !older.some(({ progress }) => progress?.[field]?.includes(entry)));
  const step = had.progress?.questProgressOrder || 0;
  // A step chosen by hand stays where it was chosen.
  const hasAdvanced = step !== had.progress?.manualStepOrder && older.every(({ progress }) => step > (progress?.questProgressOrder || 0));
  const checkedRewards = added('checkedRewards').filter((id) => isFromLog({ source: had.progress.rewardSources?.[id] }));
  const verisium = Object.entries(had.verisium).map(([scopeKey, records]) => [
    scopeKeyFor(scopeKey, owner),
    Object.fromEntries(Object.entries(records).map(([id, record]) => [id, record?.expedition || record])
      .filter(([id, record]) => isFromLog(record) && older.every(({ verisium: known, inherited }) => {
        const prior = (known[scopeKey] || inherited)?.[id];
        if (record.status !== 'expedition') return rankOf(record) > rankOf(prior);
        const expedition = prior?.expedition || (prior?.status === 'expedition' && prior);
        return !expedition || record.updatedAt !== expedition.updatedAt;
      }))),
  ]);
  return {
    progress: had.progress && {
      visitedZones: added('visitedZones'),
      completedDialogueZones: added('completedDialogueZones'),
      checkedRewards,
      uncheckedRewards: [],
      rewardSources: Object.fromEntries(checkedRewards.map((id) => [id, 'clientlog'])),
      manualStepOrder: null,
      ...(hasAdvanced ? { questProgressOrder: step } : {}),
    },
    verisium: Object.fromEntries(verisium),
  };
}

function addCredits(config, key, gains) {
  let progress = entryOf(config.characterProgress, key);
  const verisiumProgressByScope = { ...config.verisiumProgressByScope };
  for (const gain of gains) {
    progress = mergeProgress(gain.progress, progress);
    for (const [scopeKey, records] of Object.entries(gain.verisium)) {
      if (!Object.keys(records).length) continue;
      const merged = readVerisiumScope({ ...config, verisiumProgressByScope }, scopeKey);
      for (const [id, record] of Object.entries(records)) {
        if (record.status === 'expedition') mergeEntryStatus(merged, id, record);
        else if (!merged[id] || rankOf(record) > rankOf(merged[id])) merged[id] = record;
      }
      verisiumProgressByScope[scopeKey] = merged;
    }
  }
  return { characterProgress: progress ? { [key]: progress } : {}, verisiumProgressByScope };
}

/** The part of the config that changes when the log names `name` as the player. `now` is the time in the log. */
function startCredits(config, name, { strangers, since, now, isNewLogin }) {
  const key = String(name).trim().toLowerCase();
  const { creditsBefore, creditsTaken } = isNewLogin ? endLogin(config, strangers) : config;
  const own = entryOf(creditsTaken, key);
  const others = Object.fromEntries(Object.entries(creditsTaken || {}).filter(([other]) => other !== key));
  const isCurrent = (remembered) => isFromLogin(remembered, { since });
  const isMovable = ({ before, movedTo }) => isCurrent(before) && movedTo !== key;
  const next = {
    creditsBefore: [own?.before, creditsBefore].find((remembered) => remembered?.name === key && isCurrent(remembered))
      // What comes back from an earlier login is no part of this one.
      || { ...rememberProgress(config, key, now), ...(own ? { returned: own.had } : {}) },
    creditsTaken: Object.fromEntries(Object.entries(others).map(([other, taken]) => [other, isMovable(taken) ? { ...taken, movedTo: key } : taken])),
  };
  const gains = Object.values(others).filter(isMovable).map((taken) => creditsForOwner(taken, key));
  if (own) gains.unshift(own.had);
  return gains.length ? { ...next, ...addCredits(config, key, gains) } : next;
}

module.exports = { endLogin, isVerisiumScopeOf, returnCredits, startCredits, takeBackCredits, withoutLogRecords };

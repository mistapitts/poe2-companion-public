/**
 * The ONE definition of which Build Coach simulation requests are valid.
 *
 * The hub (which filters the AI's answer), the renderer (which runs the requests) and the local PoB2 engine
 * bridge (which sends them to Path of Building 2) all use this file. They previously kept separate allow-lists,
 * so a lookup the hub approved could be thrown away by the renderer. Dependency-free: `require`d by Node and
 * loaded with a plain <script> tag by the sandboxed renderer (`window.POE2_COACH_SIM`).
 */
(function attachCoachSimSchema(factory) {
  const switches = typeof module === 'object' && module?.exports ? require('./coach-combat-switches') : window.POE2_COMBAT_SWITCHES;
  const api = factory(switches);
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (typeof window === 'object' && window) window.POE2_COACH_SIM = api;
}(function createCoachSimSchema(switches) {
  const SIM_KINDS = ['history', 'query', 'bundle', 'item', 'whatif', 'synergy'];
  // The lookups the local PoB2 worker implements (`queryPobData` in pob_worker.lua).
  const QUERY_TYPES = ['skills', 'gems', 'nodes', 'uniques', 'stats'];
  const GEM_ACTIONS = ['add', 'remove', 'swap', 'toggle', 'setLevel'];
  // More than this is refused, never cut off: numbers without part of the request answer another question.
  const MAX_PER_CALCULATION = {
    gemChanges: [8, 'gem changes'], items: [6, 'items'], addNodeNames: [12, 'passives to add'], removeNodeNames: [12, 'passives to remove'],
  };
  const LIST_FIELDS = [...Object.keys(MAX_PER_CALCULATION), 'selectedSkillGroups'];
  // What only a what-if can calculate.
  const WHATIF_FIELDS = ['addNodeNames', 'removeNodeNames', 'anointNotable', 'addSupportName', 'removeSupportName', 'gemChanges', 'configOverrides', 'exportCode'];
  const MAX_PER_PASS = 6;

  // Everyday names models use for those five lookups.
  const QUERY_TYPE_ALIASES = {
    skill: 'skills',
    gem: 'gems', support: 'gems', supports: 'gems',
    node: 'nodes', passive: 'nodes', passives: 'nodes', tree: 'nodes',
    notable: 'nodes', notables: 'nodes', keystone: 'nodes', keystones: 'nodes',
    unique: 'uniques',
    stat: 'stats',
  };

  const text = (value) => (typeof value === 'string' ? value.trim() : '');
  const firstText = (...values) => values.map(text).find(Boolean) || '';
  const isPlainObject = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value));
  const isMissing = (value) => value === undefined || value === null || value === '';
  const validWeaponSet = value => isMissing(value) || [1,2,3,'1','2','3'].includes(value);
  const invalidSetMessage = 'Invalid weapon set. Choose 1, 2 or 3.';
  const hasTextEntry = (list) => Array.isArray(list) && list.some((entry) => text(entry));

  // undefined means use the active scenario, null means invalid or conflicting.
  function requestedWeaponSet(request) {
    let selected;
    for (const row of [request, ...[request?.items].flat()]) {
      const value=row?.weaponSet;
      if (value==null || value==='') continue;
      if (!validWeaponSet(value) || selected && selected!==Number(value)) return null;
      selected=Number(value);
    }
    return selected;
  }

  // A skills list can contain independent measurements. A matching header
  // cannot certify rows from a different set.
  function matchesSkillWeaponSet(result, requested) {
    if (isMissing(requested)) return true;
    const skills=Array.isArray(result?.skills) ? result.skills : [];
    const tags=[result?.measuredWeaponSet, result?.weaponSet, ...skills.flatMap(row=>[row?.measuredWeaponSet,row?.weaponSet])]
      .filter(tag=>tag!=null);
    return validWeaponSet(requested) && result?.weaponSetApplied!==false && tags.length>0 &&
      tags.every(tag=>validWeaponSet(tag) && Number(tag)===Number(requested));
  }

  /** The request with every list as a list, and its skill group under one name. Models write a single entry without a list. */
  function withLists(req) {
    const out = { ...req };
    const selected=requestedWeaponSet(req);
    if (selected===undefined) delete out.weaponSet;
    else if (selected!==null) out.weaponSet=selected;
    const groupIndex = normalizeGroupIndex(req.skillGroupIndex) ?? normalizeGroupIndex(req.socketGroupIndex);
    const groupName = firstText(req.skillGroupName, req.skillGroup);
    if (groupIndex !== null) out.skillGroupIndex = groupIndex;
    if (groupName) out.skillGroupName = groupName;
    for (const field of LIST_FIELDS) {
      if (!isMissing(out[field]) && !Array.isArray(out[field])) out[field] = [out[field]];
    }
    return out;
  }

  function normalizeQueryType(raw) {
    const key = text(raw).toLowerCase();
    if (QUERY_TYPES.includes(key)) return key;
    return Object.prototype.hasOwnProperty.call(QUERY_TYPE_ALIASES, key) ? QUERY_TYPE_ALIASES[key] : '';
  }

  function normalizeKind(raw) {
    const kind = raw === undefined || raw === null || raw === '' ? 'whatif' : String(raw).trim().toLowerCase();
    return SIM_KINDS.includes(kind) ? kind : '';
  }

  /** The kind of calculation that includes everything a request asks for: an item test and a bundle only take their items. */
  function kindFor(sr) {
    const kind = normalizeKind(sr.kind);
    if (kind !== 'item' && kind !== 'bundle') return kind;
    const isGiven = (value) => !isMissing(value) && value !== false && (typeof value !== 'object' || Object.keys(value).length > 0);
    const extraItem = kind === 'item' ? isGiven(sr.items) : Boolean(text(sr.itemText) || text(sr.listingId));
    return extraItem || WHATIF_FIELDS.some((field) => isGiven(sr[field])) ? 'whatif' : kind;
  }

  function normalizeGroupIndex(raw) {
    if (isMissing(raw) || typeof raw === 'boolean') return null;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 1 ? n : null;
  }

  /**
   * The group number of a request or gem change that is no number of a group, else undefined. Without it the change would
   * end up on whatever skill comes first, unless the skill is also given by name.
   */
  function findBadGroupIndex(entry) {
    const raw = [entry.skillGroupIndex, entry.socketGroupIndex].find((value) => !isMissing(value));
    const isNamed = Boolean(firstText(entry.skillGroupName, entry.skillGroup));
    return raw !== undefined && !isNamed && normalizeGroupIndex(raw) === null ? raw : undefined;
  }

  function normalizeBoolean(raw) {
    if (typeof raw === 'boolean') return raw;
    const key = text(raw).toLowerCase();
    if (key === 'true' || key === 'on') return true;
    if (key === 'false' || key === 'off') return false;
    return undefined;
  }

  /**
   * Returns the exact shape the PoB2 worker understands, or null when the change is not valid.
   * For a swap, `gemName` is the NEW gem and `replaceGemName` is the gem being taken out.
   * A toggle with no gem name switches a WHOLE skill group on or off, so it must say which group.
   */
  function normalizeGemChange(gc) {
    if (!isPlainObject(gc)) return null;
    const rawAction = text(gc.action).toLowerCase();
    const added = firstText(gc.gemName, gc.add, gc.name, gc.skill, gc.support, gc.skillName, gc.supportName);
    const removed = firstText(gc.replaceGemName, gc.replace, gc.remove);

    let action = '';
    if (rawAction) {
      action = GEM_ACTIONS.find((candidate) => candidate.toLowerCase() === rawAction.replace(/[\s_-]+/g, '')) || '';
      if (!action) return null;
      if (action === 'add' && added && removed) action = 'swap';
    } else if (added && removed) action = 'swap';
    else if (added) action = 'add';
    else if (removed) action = 'remove';
    else return null;

    const out = { action };
    if (findBadGroupIndex(gc) !== undefined) return null;
    const groupIndex = normalizeGroupIndex(gc.skillGroupIndex) ?? normalizeGroupIndex(gc.socketGroupIndex);
    const groupName = firstText(gc.skillGroupName, gc.skillGroup).slice(0, 512);
    if (groupIndex !== null) out.skillGroupIndex = groupIndex;
    if (groupName) out.skillGroupName = groupName;
    const enabled = normalizeBoolean(gc.enabled);
    if (enabled !== undefined) out.enabled = enabled;

    const level = Number(gc.level);
    const quality = Number(gc.quality);
    // No gem has level 0: models write it for "no level given".
    const hasLevel = !isMissing(gc.level) && level !== 0;
    const hasQuality = !isMissing(gc.quality);

    if (action === 'toggle') {
      const gem = firstText(gc.gemName, gc.name, gc.skill, gc.support, gc.skillName, gc.supportName, gc.add, gc.remove);
      if (gem) out.gemName = gem.slice(0, 100);
      else if (groupIndex === null && !groupName) return null;
      return out;
    }
    if (action === 'swap') {
      if (!added || !removed) return null;
      out.gemName = added.slice(0, 100);
      out.replaceGemName = removed.slice(0, 100);
    } else if (action === 'remove') {
      const gem = firstText(gc.gemName, gc.remove, gc.name, gc.skill, gc.support, gc.skillName, gc.supportName, gc.replaceGemName, gc.replace);
      if (!gem) return null;
      out.gemName = gem.slice(0, 100);
      return out;
    } else {
      if (!added) return null;
      if (action === 'setLevel' && !hasLevel && !hasQuality) return null;
      out.gemName = added.slice(0, 100);
    }
    if ((hasLevel && !(level >= 1 && Number.isFinite(level))) || (hasQuality && !(quality >= 0 && Number.isFinite(quality)))) return null;
    if (hasLevel) out.level = level;
    if (hasQuality) out.quality = quality;
    return out;
  }

  function isValidItemEntry(entry) {
    return isPlainObject(entry) && validWeaponSet(entry.weaponSet) && Boolean(text(entry.itemText) || text(entry.listingId));
  }

  /** Why a calculation could not include every change `raw` asks for, or '' when it can. */
  function findSimProblem(raw) {
    const req = withLists(raw);
    if (requestedWeaponSet(req)===null) return invalidSetMessage;
    for (const [field, [max, name]] of Object.entries(MAX_PER_CALCULATION)) {
      if (req[field]?.length > max) return `One calculation takes at most ${max} ${name}.`;
    }
    if (!isMissing(req.configOverrides) && !switches?.validate(req.configOverrides)) return 'A combat setting for this calculation is not supported.';
    if (normalizeKind(req.kind) === 'synergy' && !validSynergy(raw)) return 'A synergy check takes only the selected skill group.';
    const gemChanges = req.gemChanges || [];
    for (const [name, entry] of [['The calculation', req], ...gemChanges.map((change, i) => [`Gem change ${i + 1}`, change])]) {
      const badGroup = isPlainObject(entry) ? findBadGroupIndex(entry) : undefined;
      if (badGroup !== undefined) return `${name} is for skill group ${JSON.stringify(badGroup)}, but skill groups have whole numbers from 1 up.`;
    }
    const badGem = gemChanges.findIndex((change) => !normalizeGemChange(change));
    if (badGem >= 0) {
      const swap = gemChanges[badGem]?.action === 'swap';
      const reason = swap ? 'A swap needs both the gem to remove and the gem to put in its place.'
        : 'Name the gem to change, or choose a skill group to switch on or off.';
      return `Gem change ${badGem + 1} is not valid. ${reason} Use numbers for level and quality.`;
    }
    const badTarget = (req.selectedSkillGroups || []).findIndex((entry) => !isMissing(entry) && normalizeGroupIndex(entry) === null && (!text(entry) || Number.isFinite(Number(entry))));
    if (badTarget >= 0) return `Selected skill ${badTarget + 1} is neither the number of a skill group nor the name of a skill.`;
    const badItem = (req.items || []).findIndex((entry) => !isValidItemEntry(entry));
    if (badItem >= 0) return `Item ${badItem + 1} has no item text.`;
    const hasBadNode = [...(req.addNodeNames || []), ...(req.removeNodeNames || [])].some((name) => typeof name !== 'string');
    return hasBadNode ? 'Passives have to be given by name.' : '';
  }

  function validSynergy(req) {
    const allowed = ['kind','label','skillGroupIndex','socketGroupIndex'];
    if (!Object.keys(req).every(k => allowed.includes(k))) return false;
    const targets=['skillGroupIndex','socketGroupIndex'].filter(k=>!isMissing(req[k])).map(k=>{
      const value=req[k];
      return typeof value==='number' || (typeof value==='string' && /^\d+$/.test(value.trim())) ? normalizeGroupIndex(value) : null;
    });
    return targets.every(group=>Number.isSafeInteger(group) && group>=1 && group<=100) && new Set(targets).size<=1;
  }
  function isValidCoachSimRequest(raw) {
    if (!isPlainObject(raw)) return false;
    const sr = withLists(raw);
    if (requestedWeaponSet(sr)===null) return false;
    // A missing kind means "whatif"; any other unknown kind is rejected.
    const kind = kindFor(sr);
    if (!kind) return false;
    if (kind === 'synergy') return validSynergy(raw);
    if (kind === 'history') return Boolean(text(sr.query));
    if (kind === 'query') return Boolean(normalizeQueryType(sr.queryType));
    const validItems = Array.isArray(sr.items) && sr.items.length > 0 && sr.items.every(isValidItemEntry);
    if (kind === 'bundle') return validItems;
    if (kind === 'item') return Boolean(text(sr.itemText) || text(sr.listingId));
    // whatif: at least one concrete change (or a share-code export) that the engine can act on
    const validGemChanges = Array.isArray(sr.gemChanges) && sr.gemChanges.length > 0 &&
      sr.gemChanges.every((gc) => normalizeGemChange(gc) !== null);
    const validConfigOverrides = switches?.validate(sr.configOverrides) &&
      Object.values(sr.configOverrides).some((v) => v !== null && v !== undefined && (typeof v !== 'string' || v.trim().length > 0));
    return Boolean(
      hasTextEntry(sr.addNodeNames) || hasTextEntry(sr.removeNodeNames) || text(sr.anointNotable) ||
      text(sr.addSupportName) || text(sr.removeSupportName) || validGemChanges || validConfigOverrides ||
      text(sr.itemText) || text(sr.listingId) || validItems || sr.exportCode === true
    );
  }

  /**
   * Splits an AI's requests (a list or a single one) into those one pass runs, those that are too many for it, and those
   * that cannot be used. The player and the AI are told about the others.
   */
  function planSimPass(requests) {
    const list = isMissing(requests) ? [] : [requests].flat();
    const labelOf = (sr) => (text(sr?.label) || text(sr?.queryType) || 'PoB2 Check').slice(0, 80);
    const usable = [];
    const dropped = [];
    for (const sr of list) {
      if (requestedWeaponSet(sr)===null) {
        dropped.push({ label: 'PoB2 Check', reason: invalidSetMessage });
        continue;
      }
      const kind = isPlainObject(sr) ? kindFor(sr) : '';
      const problem = ['item', 'bundle', 'whatif', 'synergy'].includes(kind) ? findSimProblem(sr) : '';
      if (!problem && isValidCoachSimRequest(sr)) usable.push({ ...withLists(sr), kind });
      else dropped.push({ label: labelOf(sr), reason: problem || 'Not calculated: the request was incomplete.' });
    }
    const notRun = usable.slice(MAX_PER_PASS).map((sr) => ({ label: labelOf(sr), error: `Not calculated: one pass runs at most ${MAX_PER_PASS} checks.` }));
    return { run: usable.slice(0, MAX_PER_PASS), notRun, dropped };
  }

  return { SIM_KINDS, QUERY_TYPES, GEM_ACTIONS, requestedWeaponSet, matchesSkillWeaponSet, withLists, normalizeKind, normalizeGroupIndex, normalizeQueryType, normalizeGemChange, isValidCoachSimRequest, findSimProblem, planSimPass };
}));

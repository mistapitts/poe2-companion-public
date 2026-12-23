/**
 * The ONE definition of which Build Coach simulation requests are valid.
 *
 * The hub (which filters the AI's answer), the renderer (which runs the requests) and the local PoB2 engine
 * bridge (which sends them to Path of Building 2) all use this file. They previously kept separate allow-lists,
 * so a lookup the hub approved could be thrown away by the renderer. Dependency-free: `require`d by Node and
 * loaded with a plain <script> tag by the sandboxed renderer (`window.POE2_COACH_SIM`).
 */
(function attachCoachSimSchema(factory) {
  const api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (typeof window === 'object' && window) window.POE2_COACH_SIM = api;
}(function createCoachSimSchema() {
  const SIM_KINDS = ['history', 'query', 'bundle', 'item', 'whatif'];
  // The lookups the local PoB2 worker implements (`queryPobData` in pob_worker.lua).
  const QUERY_TYPES = ['skills', 'gems', 'nodes', 'uniques', 'stats'];
  const GEM_ACTIONS = ['add', 'remove', 'swap', 'toggle', 'setLevel'];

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
  const hasTextEntry = (list) => Array.isArray(list) && list.some((entry) => text(entry));

  function normalizeQueryType(raw) {
    const key = text(raw).toLowerCase();
    if (QUERY_TYPES.includes(key)) return key;
    return Object.prototype.hasOwnProperty.call(QUERY_TYPE_ALIASES, key) ? QUERY_TYPE_ALIASES[key] : '';
  }

  function normalizeKind(raw) {
    const kind = raw === undefined || raw === null || raw === '' ? 'whatif' : String(raw).trim().toLowerCase();
    return SIM_KINDS.includes(kind) ? kind : '';
  }

  function normalizeGroupIndex(raw) {
    if (raw === undefined || raw === null || raw === '' || typeof raw === 'boolean') return null;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 1 && n <= 200 ? n : null;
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
    } else if (added && removed) action = 'swap';
    else if (added) action = 'add';
    else if (removed) action = 'remove';
    else return null;

    const out = { action };
    const groupIndex = normalizeGroupIndex(gc.skillGroupIndex ?? gc.socketGroupIndex);
    const groupName = firstText(gc.skillGroupName, gc.skillGroup).slice(0, 80);
    if (groupIndex !== null) out.skillGroupIndex = groupIndex;
    if (groupName) out.skillGroupName = groupName;
    const enabled = normalizeBoolean(gc.enabled);
    if (enabled !== undefined) out.enabled = enabled;

    const level = Number(gc.level);
    const quality = Number(gc.quality);
    const hasLevel = gc.level !== undefined && gc.level !== null && gc.level !== '' && Number.isFinite(level) && level >= 1;
    const hasQuality = gc.quality !== undefined && gc.quality !== null && gc.quality !== '' && Number.isFinite(quality) && quality >= 0;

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
    if (hasLevel) out.level = level;
    if (hasQuality) out.quality = quality;
    return out;
  }

  function isValidItemEntry(entry) {
    return isPlainObject(entry) && Boolean(text(entry.itemText) || text(entry.listingId));
  }

  function isValidCoachSimRequest(sr) {
    if (!isPlainObject(sr)) return false;
    // A missing kind means "whatif"; any other unknown kind is rejected.
    const kind = normalizeKind(sr.kind);
    if (!kind) return false;
    if (kind === 'history') return Boolean(text(sr.query));
    if (kind === 'query') return Boolean(normalizeQueryType(sr.queryType));
    const validItems = Array.isArray(sr.items) && sr.items.length > 0 && sr.items.every(isValidItemEntry);
    if (kind === 'bundle') return validItems;
    if (kind === 'item') return Boolean(text(sr.itemText) || text(sr.listingId));
    // whatif: at least one concrete change (or a share-code export) that the engine can act on
    const validGemChanges = Array.isArray(sr.gemChanges) && sr.gemChanges.length > 0 &&
      sr.gemChanges.every((gc) => normalizeGemChange(gc) !== null);
    const validConfigOverrides = isPlainObject(sr.configOverrides) &&
      Object.values(sr.configOverrides).some((v) => v !== null && v !== undefined && (typeof v !== 'string' || v.trim().length > 0));
    return Boolean(
      hasTextEntry(sr.addNodeNames) || hasTextEntry(sr.removeNodeNames) || text(sr.anointNotable) ||
      text(sr.addSupportName) || text(sr.removeSupportName) || validGemChanges || validConfigOverrides ||
      text(sr.itemText) || text(sr.listingId) || validItems || sr.exportCode === true
    );
  }

  return { SIM_KINDS, QUERY_TYPES, GEM_ACTIONS, normalizeKind, normalizeQueryType, normalizeGemChange, isValidCoachSimRequest };
}));

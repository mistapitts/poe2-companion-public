'use strict';

const { activeRuneItem, hasBondedRunes, coachWeaponSet, coachActiveWeaponSet, preferredWeaponSkillGroup, hasThirdWeaponSet } = require('./pob-parser');

const record = value => value && typeof value === 'object' && !Array.isArray(value);
function rowsOf(rows) {
  if (Array.isArray(rows)) return rows.flatMap(row => record(row) && typeof row.slot === 'string' ? [[row.slot, row]] : []);
  return record(rows) ? Object.entries(rows) : [];
}

// Old clients use gear/equipped, sometimes inside a saved-build section. The
// caller has already bounded and projected the incoming payload as JSON data.
function guardCoachStats(data, passiveNodes = []) {
  if (!record(data)) return data;
  const out = { ...data };
  const ownNodes = [out.passives?.nodeIds, out.passiveNodes, out.passives?.passiveNodes]
    .flatMap(nodes => Array.isArray(nodes) ? nodes.map(node => record(node) ? node.id ?? node.nodeId : node) : []);
  const nodeIds = [...passiveNodes, ...ownNodes];
  const checkedActive = out.bondedRunesChecked === true && out.bondedRunesActive === true;
  for (const key of ['stats', 'gear', 'equipment']) {
    if (record(out[key]) && (out[key].gear || out[key].equipped || out[key].weaponSets)) {
      out[key] = guardCoachStats({ ...out[key], activeWeaponSet: out[key].activeWeaponSet ?? out.measuredWeaponSet ?? out.activeWeaponSet }, nodeIds);
    }
  }
  const preferred = Array.isArray(out.skills) ? preferredWeaponSkillGroup(out) : null;
  const savedSet = coachActiveWeaponSet(out);
  const allowedSets = (preferred?.weaponSets || []).filter(num => num !== 3 || hasThirdWeaponSet({ ...out, passiveNodes: nodeIds }));
  const set = allowedSets.length && !allowedSets.includes(savedSet) ? allowedSets[0] : savedSet;
  const rows = rowsOf(out.gear).concat(rowsOf(out.equipped), rowsOf(out.alternateWeaponGear));
  if (rows.length) {
    const gear = Object.create(null), alternate = Object.create(null);
    const equipped = Object.fromEntries(rows.filter(([slot, item]) => typeof slot === 'string' && record(item)));
    const hasPerSetMap = record(out.bondedRunesBySet) && Object.hasOwn(out.bondedRunesBySet, set);
    const global = hasPerSetMap
      ? out.bondedRunesBySet[set] === true
      : (set === savedSet && checkedActive) || hasBondedRunes({
          equipped,
          passiveNodes: nodeIds,
          activeWeaponSet: set,
          ...(record(out.bondedRunesBySet) ? { bondedRunesBySet: out.bondedRunesBySet } : {}),
        });
    for (const [slot, item] of Object.entries(equipped)) {
      const weaponSet = coachWeaponSet(slot);
      const active = !weaponSet || weaponSet === set;
      const canRestoreBonded = active && item.bondedWhenSetActive &&
        (global || Boolean(weaponSet && item.bondedWhenSetActive.localOnly));
      const restored = canRestoreBonded
        ? {
            ...item,
            ...(item.bondedWhenSetActive.runes ? { runes: item.bondedWhenSetActive.runes } : {}),
            ...(item.bondedWhenSetActive.mods ? { mods: item.bondedWhenSetActive.mods } : {}),
            inactiveRunes: [],
          }
        : item;
      const row = activeRuneItem(restored, active ? global : false, { weaponSetActive: active });
      if (weaponSet) row.weaponSetActive = active;
      (active ? gear : alternate)[slot] = row;
    }
    delete out.equipped;
    delete out.bondedRunesActive;
    delete out.bondedRunesChecked;
    if (global) {
      out.bondedRunesChecked = true;
      out.bondedRunesActive = true;
    } else if (hasPerSetMap) {
      out.bondedRunesChecked = true;
      out.bondedRunesActive = false;
    }
    out.gear = gear;
    out.activeWeaponSet = set;
    if (Object.keys(alternate).length) out.alternateWeaponGear = alternate;
    else delete out.alternateWeaponGear;
  }
  if (Array.isArray(out.weaponSets)) {
    out.weaponSets = out.weaponSets.filter(row => record(row) && typeof row.slot === 'string').map(row => {
      const weaponSet = coachWeaponSet(row.slot);
      return { slot: row.slot, name: row.name, baseType: row.baseType, weaponSetActive: weaponSet === set };
    });
  }
  return out;
}

module.exports = { guardCoachStats };

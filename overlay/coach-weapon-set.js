'use strict';

// Model requests can describe a hand by the weapon type or by its base slot.
function coachWeaponSlot(value, set) {
  const slot=typeof value==='string' ? value.trim().toLowerCase().replace(/[\s-]+/g,' ') : '';
  const hand=/^(?:weapon ?1|main ?hand|spears?|bows?|wands?|staff|staves|quarterstaff|quarterstaves|crossbows?|maces?|sceptres?|scepters?|swords?|axes?|daggers?|claws?|flails?)$/.test(slot)?1:
    /^(?:weapon ?2|off ?hand|shields?|bucklers?|focus|quivers?)$/.test(slot)?2:0;
  return hand ? 'Weapon '+hand+(Number(set)===2?' Swap':Number(set)===3?' Set 3':'') : '';
}

// An omitted set uses the current scenario. Never coerce another type into a set.
const validCoachWeaponSet = value => value == null || value === '' || [1,2,3,'1','2','3'].includes(value);

const { requestedWeaponSet } = require('../hub/coach-sim-schema');
module.exports = { coachWeaponSlot, validCoachWeaponSet, requestedWeaponSet };

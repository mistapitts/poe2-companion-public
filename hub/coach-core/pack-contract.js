'use strict';

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (obj, key) => record(obj) && Object.hasOwn(obj, key);
const rows = (value, key) => Array.isArray(value) ? value : Array.isArray(value?.[key]) ? value[key] : [];

/**
 * @typedef {object} GamePack
 * @property {string} id
 * @property {string} game
 * @property {string} patchFamily
 * @property {object[]|object} states
 * @property {object} sources
 * @property {object[]|object} switches
 * @property {object[]|object} patchDiffs
 * @property {object[]|object} bossBenchmarks
 * @property {object[]|object} cards
 * @property {Record<string,Function>} wordingRules
 * @property {object[]|object} stackRules
 * @property {object} calculatorAdapter Explicit on-demand calculator methods.
 */

function validateGamePack(pack) {
  if (!record(pack)) throw new TypeError('A game pack must be an object.');
  for (const key of ['id', 'game', 'patchFamily']) {
    if (typeof pack[key] !== 'string' || !pack[key].trim()) throw new TypeError('Missing game pack ' + key);
  }
  for (const key of ['states', 'sources', 'switches', 'patchDiffs', 'bossBenchmarks', 'cards', 'wordingRules', 'stackRules', 'calculatorAdapter']) {
    if (!own(pack, key) || (!record(pack[key]) && !Array.isArray(pack[key]))) throw new TypeError('Missing game pack ' + key);
  }
  for (const [values, key] of [[rows(pack.states, 'mechanics'), 'id'], [rows(pack.switches, 'switches'), 'var'], [rows(pack.cards, 'cards'), 'id']]) {
    const seen = new Set();
    for (const row of values) {
      if (typeof row?.[key] !== 'string' || !row[key] || seen.has(row[key])) throw new TypeError('Missing or repeated identifier: ' + key);
      seen.add(row[key]);
    }
  }
  return pack;
}

module.exports = { validateGamePack, record, own, rows };

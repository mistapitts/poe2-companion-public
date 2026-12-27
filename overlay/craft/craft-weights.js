'use strict';

const fs = require('node:fs');
const path = require('node:path');

const LIMIT = 1024 * 1024;
const solidWeight = value => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1e9;
const own = (object, key) => object && typeof object === 'object' && Object.hasOwn(object, key) ? object[key] : undefined;
const norm = value => typeof value === 'string' ? value.trim().toLowerCase() : '';

function readLocalWeights(file, { statSync, readFileSync }) {
  if (!file) return null;
  try {
    const info = statSync(file);
    if (!info.isFile() || info.size > LIMIT) return null;
    const raw = readFileSync(file, 'utf8');
    if (Buffer.byteLength(raw, 'utf8') > LIMIT) return null;
    const data = JSON.parse(raw);
    return data?.schema === 1 && data.weights && typeof data.weights === 'object' && !Array.isArray(data.weights) ? data : null;
  } catch {
    return null;
  }
}

function weightFor(doc, id, itemClass) {
  const scoped = own(own(doc, 'byClass'), itemClass);
  return [own(scoped, id), own(doc?.weights, id)].find(solidWeight);
}

/**
 * Public MIT weight provider: reads ONLY the user's own local profile file
 * (userData/craft-user-weights.json) and falls back cleanly to equal weights (1).
 * Never bundles or reads third-party empirical weight tables and never makes network requests.
 */
function createCraftWeights({ userData = '', fsImpl = fs } = {}) {
  const localProfile = typeof userData === 'string' && path.isAbsolute(userData) && !/^(?:\\\\|\/\/)/.test(userData);
  const user = localProfile ? readLocalWeights(path.join(userData, 'craft-user-weights.json'), fsImpl) : null;
  return {
    resolve(id, { itemClass = '' } = {}) {
      if (typeof id !== 'string' || !id || id.length > 240) return { weight: 1, basis: 'equal', estimated: true };
      const userWeight = weightFor(user, id, itemClass);
      if (userWeight !== undefined) return { weight: userWeight, basis: 'user', estimated: true };
      return { weight: 1, basis: 'equal', estimated: true };
    },
  };
}

const COE_HOME = 'https://beta.craftofexile.com?game=poe2';
function buildCraftOfExileLink(text, { includeItemText = false } = {}) {
  if (includeItemText !== true) return COE_HOME;
  if (typeof text !== 'string' || !text.trim() || text.length > 8000) return null;
  try {
    const url = COE_HOME + '&eimport=' + encodeURIComponent(text);
    return url.length <= 8000 ? url : null;
  } catch { return null; }
}

const DATABASE_CLASSES = new Set(['Rings','Amulets','Belts','Helmets','Body Armours','Gloves','Boots','Tower Shields',
  'Crest Shields','Targes','Bucklers','Foci','Quivers','Jewels','Wands','Staves','Sceptres','Bows','Crossbows',
  'Quarterstaves','Spears','One Hand Maces','Two Hand Maces','One Hand Swords','Two Hand Swords','Daggers','Talismans','Traps']);
function buildModifiersCalcLink(itemClass) {
  const name = [...DATABASE_CLASSES].find(value => norm(value) === norm(itemClass));
  return name ? 'https://poe2db.tw/us/' + encodeURIComponent(name.replace(/ /g, '_')) + '#ModifiersCalc' : null;
}

module.exports = { createCraftWeights, buildCraftOfExileLink, buildModifiersCalcLink };

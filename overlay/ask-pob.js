'use strict';

const { supportsSnapshot } = require('./renderer/ask-routing');
const STATS = {
  life: 'Life', energyShield: 'Energy shield', armour: 'Armour', evasion: 'Evasion', mana: 'Mana', spirit: 'Spirit',
  spiritUnreserved: 'Unreserved spirit', spiritReserved: 'Total spirit reserved by all skills', combinedDps: 'Damage', averageDamage: 'Average hit', totalEhp: 'Effective hit pool',
  str: 'Strength', dex: 'Dexterity', int: 'Intelligence', hitChance: 'Hit chance', critChance: 'Critical hit chance',
  fireRes: 'Fire resistance', coldRes: 'Cold resistance', lightningRes: 'Lightning resistance', chaosRes: 'Chaos resistance',
};

// This is a read-only calculation of a specified, saved character. Only numbers
// may cross into the chosen Ask answer path; never include the XML or paths.
async function askSnapshot({ question, characterName }, { getConfig, loadBuild, engine }) {
  const config = getConfig();
  if (config?.askAiUsePob !== true || config.slimMode === true) return null;
  if (!supportsSnapshot(question)) return null;
  const name = typeof characterName === 'string' ? characterName.trim().slice(0, 100) : '';
  if (!name || !engine?.getAvailability().available) return null;
  const build = loadBuild(name);
  if (!build?.rawXml || String(build.characterName || '').toLowerCase() !== name.toLowerCase()) return null;
  const reply = await engine.queryPobData(build.rawXml, { characterName: name, queryType: 'stats' });
  const latest = getConfig();
  if (!reply?.ok || latest?.askAiUsePob !== true || latest.slimMode === true) return null;
  const result = {};
  for (const key of Object.keys(STATS)) {
    const value = reply.stats?.[key];
    if (Number.isFinite(value)) result[key] = value;
  }
  if (!Object.keys(result).length) return null;
  if (Number.isFinite(result.spirit) && Number.isFinite(result.spiritUnreserved)) {
    result.spiritReserved = Math.max(0, result.spirit - result.spiritUnreserved);
  }
  if (reply.stats?.primaryMetricLabel === 'Avg Hit') result.primaryMetricLabel = 'Avg Hit';
  return result;
}

function snapshotText(snapshot) {
  return Object.entries(STATS).filter(([key]) => Number.isFinite(snapshot?.[key])).map(([key, label]) =>
    (key === 'combinedDps' ? snapshot.primaryMetricLabel === 'Avg Hit' ? 'Average hit' : 'DPS' : label) + ': ' + snapshot[key]).join('; ');
}

module.exports = { askSnapshot, snapshotText };

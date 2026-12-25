'use strict';

const { supportsSnapshot } = require('./renderer/ask-routing');
const STATS = {
  life: 'Life', energyShield: 'Energy shield', armour: 'Armour', evasion: 'Evasion', mana: 'Mana', spirit: 'Spirit',
  spiritUnreserved: 'Unreserved spirit', spiritReserved: 'Total spirit reserved by all skills', combinedDps: 'Damage', averageDamage: 'Average hit', totalEhp: 'Effective hit pool',
  str: 'Strength', dex: 'Dexterity', int: 'Intelligence', accuracy: 'Accuracy', hitChance: 'Hit chance', critChance: 'Critical hit chance',
  speed: 'Skill uses per second', blockChance: 'Block chance', moveSpeedPct: 'Movement speed change (%)',
  fireRes: 'Fire resistance', coldRes: 'Cold resistance', lightningRes: 'Lightning resistance', chaosRes: 'Chaos resistance',
  fireResMax: 'Maximum fire resistance', coldResMax: 'Maximum cold resistance', lightningResMax: 'Maximum lightning resistance', chaosResMax: 'Maximum chaos resistance',
};

const TIERS = new Set(['auto', 'campaign', 't1-5', 't6-10', 't11-15', 't16+', 'pinnacle']);
const GOALS = new Set(['balanced', 'mapping', 'bossing']);
const pickInt = (value, max) => Number.isInteger(value) && value > 0 && value <= max ? value : undefined;

function requestedSkill(question) {
  const words = String(question || '').match(/\bmy\s+([\p{L}][\p{L}0-9'’ -]{0,46}?)\s+(?:dps|damage|average hit|(?:attack|cast) speed)\b/iu)?.[1]
    || String(question || '').match(/\b(?:dps|damage|average hit|(?:attack|cast) speed)\s+(?:of|for|with)\s+(?:my\s+)?([\p{L}][\p{L}0-9'’ -]{0,46})(?=[?!.]|$)/iu)?.[1];
  const name = words?.trim().replace(/^(?:(?:current|main|saved) )+(?=.)/i, '');
  return name && !/^(?:current|total|combined|overall|main|saved|build|character|base|spell|attack|cast|fire|cold|lightning|physical|chaos|minion|melee|ranged)$/i.test(name) ? name : undefined;
}

function calculationOptions(build, fallback, context, question) {
  const number = pickInt(context?.campaignAct, 7) ?? pickInt(fallback?.campaignAct, 7);
  const waystoneTier = [context?.waystoneTier, fallback?.waystoneTier].find(value => TIERS.has(value)) || 'auto';
  const farmingGoal = [context?.farmingGoal, fallback?.farmingGoal].find(value => GOALS.has(value)) || 'balanced';
  const campaignAct = number ?? (waystoneTier === 'auto' && build.configResistancePenalty === -60 ? 7 : undefined);
  const liveCharLevel = pickInt(context?.liveCharLevel, 100) ?? pickInt(fallback?.liveCharLevel, 100);
  const skill = requestedSkill(question);
  const selectedSkillGroups = skill ? [skill] : (Array.isArray(context?.selectedSkillGroups) ? context.selectedSkillGroups : [])
    .filter(value => pickInt(value, 100) || (typeof value === 'string' && /^\d+$/.test(value) && pickInt(Number(value), 100))).slice(0, 4);
  return { waystoneTier, farmingGoal, campaignAct, liveCharLevel, ...(selectedSkillGroups?.length ? { selectedSkillGroups } : {}) };
}

// This is a read-only calculation of a specified, saved character. Only numbers
// may cross into the chosen Ask answer path; never include the XML or paths.
async function askSnapshot({ question, characterName, context }, { getConfig, loadBuild, getBuildSettings, engine }) {
  const config = getConfig();
  if (config?.askAiUsePob !== true || config.slimMode === true) return null;
  if (!supportsSnapshot(question)) return null;
  const name = typeof characterName === 'string' ? characterName.trim().slice(0, 100) : '';
  if (!name || !engine?.getAvailability().available) return null;
  const build = loadBuild(name);
  if (!build?.rawXml || String(build.characterName || '').toLowerCase() !== name.toLowerCase()) return null;
  const options = calculationOptions(build, getBuildSettings?.(name, config), context, question);
  const reply = await engine.queryPobData(build.rawXml, { characterName: name, queryType: 'stats', ...options });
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
  return Object.entries(STATS).filter(([key]) => Number.isFinite(snapshot?.[key]) &&
    !(key === 'averageDamage' && snapshot.primaryMetricLabel === 'Avg Hit' && snapshot.combinedDps === snapshot.averageDamage)).map(([key, label]) =>
    (key === 'combinedDps' ? snapshot.primaryMetricLabel === 'Avg Hit' ? 'Average hit' : 'DPS' : label) + ': ' + snapshot[key]).join('; ');
}

module.exports = { askSnapshot, snapshotText };

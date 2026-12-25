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

const normalized = value => String(value || '').normalize('NFKC').trim().toLowerCase().replace(/[’]/g, "'");
function requestedSkill(build, question) {
  const groups = build.skills || require('../hub/pob-parser').parsePobXml(build.rawXml)?.skills || [];
  const names = groups.filter(group => group?.enabled !== false).flatMap(group => [
    group.activeSkill?.enabled !== false && !group.activeSkill?.isSupport ? group.activeSkill?.name : '',
    ...(group.triggeredSkills || []),
    ...(group.gems || []).filter(gem => gem?.enabled !== false && gem?.isSupport === false).map(gem => gem.name),
  ]).filter(name => typeof name === 'string' && name.length < 100);
  const text = normalized(question);
  const stat = '(?:dps|damage|average hit|(?:attack|cast) speed|reserved spirit|crit(?:ical)?(?: (?:hit|strike))? (?:chance|damage|multiplier))';
  for (const name of [...new Set(names)].sort((a, b) => b.length - a.length)) {
    const token = normalized(name).replace(/[-[\]{}()*+?.,\\^$|#]/g, '\\$&');
    const measured = new RegExp("(?:^|\\bmy\\s+|\\bfor\\s+|\\bwith\\s+)" + token + "(?:'s)?\\s+" + stat + "\\b"
      + '|\\b' + stat + '\\s+(?:does my|for|of|with)\\s+(?:my\\s+)?' + token + '(?=\\s|[?!.]|$)', 'i');
    if (measured.test(text)) return name;
  }
  return undefined;
}

function calculationOptions(build, fallback, context, question) {
  const number = pickInt(context?.campaignAct, 7) ?? pickInt(fallback?.campaignAct, 7);
  const waystoneTier = [context?.waystoneTier, fallback?.waystoneTier].find(value => TIERS.has(value)) || 'auto';
  const farmingGoal = [context?.farmingGoal, fallback?.farmingGoal].find(value => GOALS.has(value)) || 'balanced';
  const savedPenalty = build.configResistancePenalty;
  const importedAct = Number.isInteger(savedPenalty / 10) && savedPenalty > -60 && savedPenalty <= 0 ? 1 - savedPenalty / 10 : undefined;
  const campaignAct = number ?? importedAct;
  const liveCharLevel = pickInt(context?.liveCharLevel, 100) ?? pickInt(fallback?.liveCharLevel, 100);
  const skill = requestedSkill(build, question);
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

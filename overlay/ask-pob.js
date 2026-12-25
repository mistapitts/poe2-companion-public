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

const norm = value => String(value || '').normalize('NFKC').trim().toLowerCase().replace(/[’‘]/g, "'");
const escape = value => value.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
function skillTarget(build, question, requested) {
  if (!Array.isArray(build.skills)) build = { ...build, skills: require('../hub/pob-parser').parsePobXml(build.rawXml)?.skills || [] };
  const known = new Map();
  const add = (value, enabled) => {
    if (typeof value !== 'string' || value.length > 100 || !norm(value)) return;
    const key = norm(value);
    if (!known.has(key) || enabled) known.set(key, { value, enabled });
  };
  for (const group of build.skills || []) {
    if (!group) continue;
    const active = group.enabled !== false;
    const gems = (group.gems || []).filter(gem => gem?.isSupport === false);
    const mayMeasure = name => {
      const same = gems.filter(gem => norm(gem.name) === norm(name));
      return active && (!same.length || same.some(gem => gem.enabled !== false));
    };
    if (!group.activeSkill?.isSupport) add(group.activeSkill?.name, group.activeSkill?.enabled !== false && mayMeasure(group.activeSkill?.name));
    for (const skill of group.triggeredSkills || []) add(skill, mayMeasure(skill));
    for (const gem of gems) add(gem.name, active && gem.enabled !== false);
  }
  const text = norm(question);
  const stat = '(?:dps|damage per second|damage|average hit|(?:cast|attack) speed|reserved spirit|crit(?:ical)?(?: (?:hit|strike))? (?:chance|damage|multiplier))';
  const modifier = '(?:(?:current|main|saved)\\s+)*';
  const nameAfter = '(?:does my|(?:(?:do i (?:deal|do)|am i (?:dealing|doing))\\s+)?(?:for|of|with)(?:\\s+my)?)';
  for (const name of [...known.keys()].sort((a, b) => b.length - a.length)) {
    const token = escape(name);
    const end = '(?=\\s|[?!.]|$)';
    const measured = new RegExp("(?:^|\\bmy\\s+|\\bfor\\s+|\\bwith\\s+)" + modifier + token + "(?:'s)?\\s+" + stat +
      '\\b|\\b' + stat + '\\s+' + nameAfter + '\\s+' + modifier + token + end, 'i');
    const altered = new RegExp('\\bwhat if i\\s+(?:add|remove|swap|replace|support)\\b[^?]{0,100}\\b(?:to|from|on|in|with)\\s+my\\s+' + modifier + token + end, 'i');
    if (measured.test(text) || altered.test(text)) {
      return { explicit: true, name: known.get(name).enabled ? known.get(name).value : undefined };
    }
  }
  const plainName = "([\\p{L}][\\p{L}\\d'’ -]{0,64}?)";
  const before = new RegExp("\\bmy\\s+" + modifier + plainName + "(?:'s)?\\s+" + stat + "\\b", "iu").exec(text);
  const after = new RegExp("\\b" + stat + "\\s+" + nameAfter + "\\s+" + modifier + plainName + "\\s*(?:do\\s*)?(?=[?!.]|$)", "iu").exec(text);
  const alteration = new RegExp("\\bwhat if i\\s+(?:add|remove|swap|replace|support)\\b[^?]{0,100}\\b(?:to|from|on|in|with)\\s+my\\s+" +
    modifier + plainName + "\\s*(?=[?!.]|$)", "iu").exec(text);
  const guess = norm(before?.[1] || after?.[1] || alteration?.[1]);
  const generic = /^(?:(?:entire|overall|total|combined|single target|unbuffed|current|main|saved|character|build|skill|average(?: hit)?|crit|bossing|weapon|(?:this |my )?(?:weapon|staff|wand|bow|spear|build|character)|everything|all skills|my setup|attack|cast|spell|fire|cold|lightning|physical|chaos|minion|melee|ranged)(?:'s)?)(?:\s+(?:skill|build|character|weapon))?$/i;
  if (guess && !generic.test(guess)) return { explicit: true };
  const wanted = norm(requested);
  return wanted ? { explicit: true, name: known.get(wanted)?.enabled ? known.get(wanted).value : undefined } : { explicit: false };
}
function requestedSkill(build, question, requested) {
  return skillTarget(build, question, requested).name;
}


function calculationOptions(build, fallback, context, question) {
  const number = pickInt(context?.campaignAct, 7) ?? pickInt(fallback?.campaignAct, 7);
  const waystoneTier = [context?.waystoneTier, fallback?.waystoneTier].find(value => TIERS.has(value)) || 'auto';
  const farmingGoal = [context?.farmingGoal, fallback?.farmingGoal].find(value => GOALS.has(value)) || 'balanced';
  const savedPenalty = build.configResistancePenalty;
  const importedAct = Number.isFinite(savedPenalty) && Number.isInteger(savedPenalty / 10) && savedPenalty > -60 && savedPenalty <= 0 ? 1 - savedPenalty / 10 : undefined;
  const furthest = String(fallback?.furthestAct || build.furthestAct || '');
  const campaignAct = number ?? (/^endgame\b/i.test(furthest) ? 7 : Number(/^Act ([1-6])$/i.exec(furthest)?.[1]) || importedAct);
  const liveCharLevel = pickInt(context?.liveCharLevel, 100) ?? pickInt(fallback?.liveCharLevel, 100);
  const { name: skill } = skillTarget(build, question);
  const selectedSkillGroups = skill ? [skill] : (Array.isArray(context?.selectedSkillGroups) ? context.selectedSkillGroups : [])
    .filter(value => pickInt(value, 100) || (typeof value === 'string' && /^\d+$/.test(value) && pickInt(Number(value), 100))).slice(0, 4);
  return { waystoneTier, farmingGoal, campaignAct, liveCharLevel, ...(selectedSkillGroups?.length ? { selectedSkillGroups } : {}), ...(skill ? { exactSkill: skill } : {}) };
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
  const target = skillTarget(build, question);
  if (target.explicit && !target.name) return { error: 'unsupported_query' };
  const options = calculationOptions(build, getBuildSettings?.(name, config), context, question);
  const reply = await engine.queryPobData(build.rawXml, { characterName: name, queryType: 'stats', ...options });
  const latest = getConfig();
  if (latest?.askAiUsePob !== true || latest.slimMode === true) return null;
  if (target.name && (!reply?.ok || norm(reply.measuredSkill) !== norm(target.name))) return { error: 'unsupported_query' };
  if (!reply?.ok) return null;
  const result = {};
  for (const key of Object.keys(STATS)) {
    const value = reply.stats?.[key];
    if (Number.isFinite(value)) result[key] = value;
  }
  if (!Object.keys(result).length) return null;
  if (Number.isFinite(result.spirit) && Number.isFinite(result.spiritUnreserved)) {
    result.spiritReserved = Math.max(0, result.spirit - result.spiritUnreserved);
  }
  if (target.name && reply.measuredSkill) result.measuredSkill = reply.measuredSkill;
  if (reply.stats?.primaryMetricLabel === 'Avg Hit') result.primaryMetricLabel = 'Avg Hit';
  return result;
}

function snapshotText(snapshot) {
  const stats = Object.entries(STATS).filter(([key]) => Number.isFinite(snapshot?.[key]) &&
    !(key === 'averageDamage' && snapshot.primaryMetricLabel === 'Avg Hit' && snapshot.combinedDps === snapshot.averageDamage)).map(([key, label]) =>
    (key === 'combinedDps' ? snapshot.primaryMetricLabel === 'Avg Hit' ? 'Average hit' : 'DPS' : label) + ': ' + snapshot[key]).join('; ');
  return stats && snapshot?.measuredSkill ? 'Measured skill: ' + snapshot.measuredSkill + '; ' + stats : stats;
}

module.exports = { askSnapshot, snapshotText, skillTarget };

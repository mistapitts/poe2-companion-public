'use strict';

const { supportsSnapshot } = require('./renderer/ask-routing');
const { knownSkillTags } = require('../hub/skill-tags');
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
const SKELETAL_MINION_RE = /^(skeletal (?:sniper|arsonist|brute|frost mage|reaver|storm mage|warrior)) minion$/i;
const MINION_PAIRS = [['Demon Magus', 'Summon Demon Magus'], ['Detonate Minion', 'Explosive Demise']];
const measuredName = value => {
  const name = norm(value).replace(SKELETAL_MINION_RE, '$1').replace(/^(?:re)?load\s+/, '');
  return MINION_PAIRS.find(pair => pair.some(alias => norm(alias) === name))?.[0].toLowerCase() || name;
};
const escape = value => value.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
function skillTarget(build, question, requested) {
  if (!Array.isArray(build.skills)) build = { ...build, skills: require('../hub/pob-parser').parsePobXml(build.rawXml)?.skills || [] };
  const known = new Map();
  const add = (value, enabled) => {
    if (typeof value !== 'string' || value.length > 100 || !norm(value)) return;
    const put = name => {
      const key = norm(name);
      if (!known.has(key) || enabled) known.set(key, { value: name, enabled });
    };
    put(value);
    if (knownSkillTags(value).includes('Crossbow')) {
      put('Load ' + value);
      put('Reload ' + value);
    }
    const gem = /^(Skeletal (?:Sniper|Arsonist|Brute|Frost Mage|Reaver|Storm Mage|Warrior))( Minion)?$/i.exec(value);
    if (gem) put(gem[2] ? gem[1] : gem[1] + ' Minion');
    const special = MINION_PAIRS.find(pair => measuredName(value) === norm(pair[0]));
    for (const alias of special || []) put(alias);
  };
  for (const group of build.skills || []) {
    if (!group) continue;
    const active = group.enabled !== false;
    const gems = (group.gems || []).filter(gem => gem?.isSupport === false);
    const mayMeasure = name => {
      const same = gems.filter(gem => measuredName(gem.name) === measuredName(name));
      return active && (!same.length || same.some(gem => gem.enabled !== false));
    };
    if (!group.activeSkill?.isSupport) add(group.activeSkill?.name, group.activeSkill?.enabled !== false && mayMeasure(group.activeSkill?.name));
    for (const skill of group.triggeredSkills || []) add(skill, mayMeasure(skill));
    for (const gem of gems) add(gem.name, active && gem.enabled !== false);
  }
  const text = norm(question);
  const stat = '(?:dps|damage(?: per second)?|average hit|(?:cast|attack) speed|reserved spirit|crit(?:ical)?(?: (?:hit|strike))? (?:chance|damage|multiplier))';
  const modifier = '(?:(?:current|main|saved|total|overall|combined|single[- ]target|unbuffed|average(?!\\s+hit\\b)|max(?:imum)?|full|base|raw|effective)\\s+)*';
  const leadContext = '(?:(?:right now|currently|at the moment|overall|total|combined|in\\s+(?:a|my|the)(?:\\s+full)?\\s+party\\s*[,:]?|(?:(?:while|when)\\s+)?(?:solo|alone)\\s*[,:]?|in\\s+(?:(?:t\\d+\\s+|(?:tier\\s+)?\\d+\\s*)?maps|endgame(?:\\s+maps)?)\\s*[,:]?|(?:while|when)?\\s*(?:clearing|running)\\s+(?:t\\d+\\s+|(?:tier\\s+)?\\d+\\s*)?maps\\s*[,:]?|for\\s+(?:mapping|clearing|boss(?:es|ing)?|(?:a|the)\\s+(?:pinnacle\\s+|map\\s+)?boss)\\s*[,:]?|(?:on|against|vs\\.?|versus)\\s+(?:(?:a|the|pinnacle|map)\\s+){0,2}boss(?:es)?\\s*[,:]?|(?:on|with|in|from|using)\\s+(?:(?:my|the)\\s+)?weapon\\s+set\\s+[123]\\s*[,:]?)\\s+)*';
  const nameAfter = '(?:(?:,\\s*)?(?:right now|currently|at the moment)\\s*[,:]?\\s*)?(?:does(?:\\s+my)?|' + leadContext + '(?:(?:(?:do i (?:deal|do|have|get|hit|reach|output|put out)|am i (?:dealing|doing|hitting|getting))\\s+' + leadContext + ')?(?:(?:(?:when|while)\\s+)(?:i\\s+(?:use|cast|run|play|attack with)|(?:using|casting|channeling|triggering|running|playing|attacking with))|if\\s+i\\s+(?:use|cast|run|play|attack with)|(?:using|casting|channeling|triggering|running|playing|attacking with)|(?:when|while)|for|of|with|on|from)(?:\\s+my)?))';
  // Recognized non-skill trailing context allowed after a skill name without punctuation.
  const suffixUnit = '(?:do|is active|in (?:a|my|the)(?: full)? party|(?:(?:while|when)\\s+)?(?:solo|alone)|in (?:maps|endgame(?:\\s+maps)?|(?:tier |t)?\\d+\\s*maps?)|(?:(?:while|when)\\s+)?(?:clearing|running)\\s+(?:(?:tier |t)?\\d+\\s*)?maps?|for (?:mapping|boss(?:ing|es)?|clearing|(?:a|the)\\s+(?:pinnacle |map )?boss|(?:tier |t)?\\d+\\s*maps?)|at level \\d+|using my (?:(?:current|saved|equipped)\\s+)?(?:gear|setup|weapon|build|items?)|on (?:this|my) (?:character|build)|(?:on|with|in|from|using|when\\s+i(?:\'m|\\s+am)\\s+using|when\\s+i\\s+use)\\s+(?:(?:my|the)\\s+)?weapon\\s+set\\s+[123]|(?:against|on|vs\\.?|versus)\\s+(?:(?:a|the|pinnacle|map)\\s+){0,2}boss(?:es)?|right now|currently|please)';
  const suffix = '(?:\\s+' + suffixUnit + ')*';
  const end = suffix + '\\s*(?=[?!.,;:]|$)';
  const equipmentSet =
    text.match(/\b(?:with|on|in|from|using|when\s+i(?:'m|\s+am)\s+using|when\s+i\s+use)\s+(?:(?:my|the)\s+)?weapon\s+set\s+([123])\b/i) ||
    text.match(/\bweapon\s+set\s+([123])\s+(?:dps|damage|average\s+hit|(?:cast|attack)\s+speed|crit(?:ical)?(?:\s+(?:hit|strike))?\s+chance)\b/i);
  const requestedSet = equipmentSet ? Number(equipmentSet[1]) : undefined;
  for (const name of [...known.keys()].sort((a, b) => b.length - a.length)) {
    const token = escape(name);
    const measured = new RegExp("(?:^|\\bmy\\s+|\\bfor\\s+|\\bwith\\s+)" + modifier + token + "(?:'s)?\\s+" + stat +
      '\\b|\\b' + stat + '(?:\\s*,)?\\s+' + nameAfter + '\\s+' + modifier + token + end, 'i');
    const altered = new RegExp('\\bwhat if i\\s+(?:add|remove|swap|replace|support)\\b[^?]{0,100}\\b(?:to|from|on|in|with)\\s+my\\s+' + modifier + token + end, 'i');
    if (measured.test(text) || altered.test(text)) {
      return { explicit: true, name: known.get(name).enabled ? known.get(name).value : undefined, ...(requestedSet ? { requestedSet } : {}) };
    }
  }
  // A named pair is not permission to substitute a single default skill.
  const joined = new RegExp('\\b' + stat + '(?:\\s*,)?\\s+(?:from|with|of)\\s+([^?!.;,]{1,150}?\\s+and\\s+[^?!.;,]{1,75}?)' + end, 'iu').exec(text);
  const pair = joined?.[1].split(/\s+and\s+/i).map(name => norm(name.replace(/^(?:my|the)\s+/i, '')));
  if (pair?.length >= 2 && pair.length <= 4 && pair.some(name => known.has(name))) {
    if (!pair.every(name => known.get(name)?.enabled)) return { explicit: true };
    return { explicit: true, names: [...new Set(pair.map(name => known.get(name).value))], ...(requestedSet ? { requestedSet } : {}) };
  }
  const plainName = "([\\p{L}\\d][\\p{L}\\d'’ -]{0,64}?)";
  const before = new RegExp("\\bmy\\s+" + modifier + plainName + "(?:'s)?\\s+" + stat + "\\b", "iu").exec(text);
  const after = new RegExp("\\b" + stat + "(?:\\s*,)?\\s+" + nameAfter + "\\s+" + modifier + plainName + end, "iu").exec(text);
  const alteration = new RegExp("\\bwhat if i\\s+(?:add|remove|swap|replace|support)\\b[^?]{0,100}\\b(?:to|from|on|in|with)\\s+my\\s+" +
    modifier + plainName + "\\s*(?=[?!.]|$)", "iu").exec(text);
  const generic = /^(?:(?:(?:my|this|that|the|a|an|all|fully|completely|equipped|current|main|saved|total|overall|combined|entire|unbuffed|buffed|single[- ]target|average|max(?:imum)?|full|base|raw|effective)\s+)*(?:gear|setup|character|build|skill|(?:all )?skills|all sources|sources?|passive tree|tree|passives?|weapon\s+set\s+[123]|weapon|staff|wand|bow|crossbow|spear|mace|quarterstaff|everything|buffs?|charges?|flasks?|auras?|curses?|enemies|monsters|buffed|unbuffed|moving|standing still|stationary|playing|mapping|clearing|bossing|maps?|solo|alone|in a party|party|co-?op|delve|breach|ritual|expedition|simulacrum|sanctum|trials?|pinnacle|campaign|endgame|acts?|(?:tier |t)?\d+\s*maps?|boss(?:es|ing)?|(?:pinnacle |map )?boss(?:es)?|shocked|chilled|frozen|ignited|poisoned|bleeding|low life|full life|low mana|full mana|surrounded|blinded|cursed|leeching|parrying|shapeshifted|sprinting|channelling|readied|(?:fire|cold|lightning|physical|chaos|elemental|minion|melee|ranged|spell|attack|cast)|average hit|dps|crit)|(?:(?:my|this|equipped|current|main|saved|total|overall|combined|entire|unbuffed|buffed|single[- ]target|average|max(?:imum)?|full|base|raw|effective)\s*)+)(?:'s)?$/i;
  const multiStat = /^(?:(?:max(?:imum)? |total )?(?:life|mana|spirit|armou?r|evasion|energy shield|dps|damage|average hit|(?:fire|cold|lightning|chaos) resistance)\s+and\s*)+$/i;
  const guesses = [after?.[1], alteration?.[1], before?.[1]].filter(Boolean).map(norm);
  if (guesses.some(guess => !generic.test(guess) && !multiStat.test(guess))) return { explicit: true };
  if (requestedSet) return { explicit: false, requestedSet };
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
  const target = skillTarget(build, question);
  const skill = target.name;
  const selectedSkillGroups = skill ? [skill] : (Array.isArray(context?.selectedSkillGroups) ? context.selectedSkillGroups : [])
    .filter(value => pickInt(value, 100) || (typeof value === 'string' && /^\d+$/.test(value) && pickInt(Number(value), 100))).slice(0, 4);
  return {
    waystoneTier,
    farmingGoal,
    campaignAct,
    liveCharLevel,
    ...(selectedSkillGroups?.length ? { selectedSkillGroups } : {}),
    ...(skill ? { exactSkill: skill } : {}),
    ...(target.requestedSet ? { weaponSet: target.requestedSet } : {}),
  };
}

function requestedPairMetric(question) {
  const text = norm(question);
  if (/\b(?:cast|attack)\s+speed\b/i.test(text)) return { key: 'speed', label: 'Skill uses per second' };
  if (/\baverage\s+hit\b/i.test(text)) return { key: 'averageDamage', label: 'Average hit' };
  if (/\bcrit(?:ical)?(?:\s+(?:hit|strike))?\s+chance\b/i.test(text)) return { key: 'critChance', label: 'Critical hit chance' };
  return null;
}

function measuredSetOf(reply) {
  const value = reply.measuredWeaponSet ?? reply.weaponSet ?? reply.stats?.weaponSet ?? reply.activeWeaponSet;
  return pickInt(typeof value === 'string' ? Number(value) : value, 3);
}

function isSkillEnabledOnWeaponSet(build, skillName, requestedSet) {
  const needle = measuredName(skillName);
  return (build?.skills || []).some(group =>
    group && group.enabled !== false && group.activeSkill?.enabled !== false &&
    (!Array.isArray(group.weaponSets) || group.weaponSets.map(Number).includes(requestedSet)) &&
    [group.activeSkill?.name, ...(group.triggeredSkills || []), ...(group.gems || []).filter(g => g?.isSupport === false && g.enabled !== false).map(g => g.name)]
      .some(name => measuredName(name) === needle));
}

function selectRequestedWeaponSetGroup(build, requestedSet, preferredIndices = []) {
  const skills = Array.isArray(build?.skills) ? build.skills : [];
  const enabled = skills.filter(group =>
    group && group.enabled !== false && group.activeSkill?.enabled !== false && pickInt(group.index, 100));
  const exclusive = enabled.filter(group => {
    const sets = Array.isArray(group.weaponSets) ? group.weaponSets.map(Number) : [];
    return sets.includes(requestedSet) && (requestedSet === 3 ? sets.length === 1 : !sets.includes(requestedSet === 1 ? 2 : 1));
  });
  const matching = exclusive.length
    ? exclusive
    : enabled.filter(group => Array.isArray(group.weaponSets) && group.weaponSets.map(Number).includes(requestedSet));
  if (!matching.length) return null;
  const indices = matching.map(group => group.index);
  const preferred = (Array.isArray(preferredIndices) ? preferredIndices : [])
    .map(value => Number(value))
    .find(value => indices.includes(value));
  return preferred || indices[0];
}

// This is a read-only calculation of a specified, saved character. Only numbers
// may cross into the chosen Ask answer path; never include the XML or paths.
async function askSnapshot({ question, characterName, context }, { getConfig, loadBuild, getBuildSettings, engine }) {
  const config = getConfig();
  if (config?.askAiUsePob !== true || config.slimMode === true) return null;
  if (!supportsSnapshot(question)) return null;
  const name = typeof characterName === 'string' ? characterName.trim().slice(0, 100) : '';
  if (!name || !engine?.getAvailability().available) return null;
  const rawBuild = loadBuild(name);
  if (!rawBuild?.rawXml || String(rawBuild.characterName || '').toLowerCase() !== name.toLowerCase()) return null;
  const parsed = Array.isArray(rawBuild.skills) ? null : require('../hub/pob-parser').parsePobXml(rawBuild.rawXml);
  const build = parsed ? { ...rawBuild, skills: parsed.skills, weaponSetCount: parsed.weaponSetCount } : rawBuild;
  const target = skillTarget(build, question);
  // When the set itself is locked, let the worker resolve a duplicate
  // skill on the saved set. An unscoped name can select the first copy.
  const unavailableSet = target.requestedSet > Number(build.weaponSetCount);
  if (target.explicit && !target.name && !target.names?.length) return { error: 'unsupported_query' };
  const baseOptions = calculationOptions(build, getBuildSettings?.(name, config), context, question);

  if (target.names?.length) {
    const pairMetric = requestedPairMetric(question);
    const perSkill = [];
    const unavailableNames = [];
    const queryNames = [];
    for (const skillName of target.names) {
      if (target.requestedSet && !unavailableSet && !isSkillEnabledOnWeaponSet(build, skillName, target.requestedSet)) {
        unavailableNames.push(skillName);
      } else {
        queryNames.push(skillName);
      }
    }
    if (!queryNames.length) return { error: 'unsupported_query' };
    let appliedSet = target.requestedSet ? true : undefined;
    let measuredSet = undefined;
    for (const skillName of queryNames) {
      const skillReply = await engine.queryPobData(build.rawXml, {
        characterName: name,
        queryType: 'stats',
        ...baseOptions,
        selectedSkillGroups: [skillName],
        exactSkill: skillName,
        ...(target.requestedSet ? { weaponSet: target.requestedSet } : {}),
      });
      const latest = getConfig();
      if (latest?.askAiUsePob !== true || latest.slimMode === true) return null;
      if (!skillReply?.ok || (measuredName(skillReply.measuredSkill) !== measuredName(skillName) && measuredName(skillReply.matchedTrigger) !== measuredName(skillName))) {
        if (target.requestedSet && queryNames.length > 1) {
          unavailableNames.push({ skillName, setNum: Number.isInteger(measuredSet) ? measuredSet : target.requestedSet });
          continue;
        }
        return { error: 'unsupported_query' };
      }
      if (target.requestedSet) {
        const actual = measuredSetOf(skillReply);
        if (actual && measuredSet && actual !== measuredSet) return { error: 'unsupported_query' };
        if (skillReply.weaponSetApplied === false || actual && actual !== target.requestedSet) appliedSet = false;
        if (actual) measuredSet = actual;
      }
      if (pairMetric) {
        const metricVal = Number.isFinite(skillReply.stats?.[pairMetric.key]) ? skillReply.stats[pairMetric.key] : undefined;
        if (!Number.isFinite(metricVal)) return { error: 'unsupported_query' };
        perSkill.push({
          skillName: skillReply.measuredSkill || skillName,
          metricLabel: pairMetric.label,
          metricKey: pairMetric.key,
          value: metricVal,
          ...(pairMetric.key === 'averageDamage' ? { averageDamage: metricVal } : {}),
        });
      } else {
        const isAvg = skillReply.stats?.primaryMetricLabel === 'Avg Hit';
        const dpsVal = Number.isFinite(skillReply.stats?.combinedDps) ? skillReply.stats.combinedDps : undefined;
        const avgVal = Number.isFinite(skillReply.stats?.averageDamage) ? skillReply.stats.averageDamage : dpsVal;
        perSkill.push({
          skillName: skillReply.measuredSkill || skillName,
          metricLabel: isAvg ? 'Avg Hit' : 'DPS',
          ...(isAvg ? { averageDamage: avgVal } : { dps: dpsVal }),
        });
      }
    }
    if (!perSkill.length) return { error: 'unsupported_query' };
    for (const item of unavailableNames) {
      const skillName = typeof item === 'string' ? item : item.skillName;
      const setLabel = typeof item === 'string' ? (appliedSet === false && measuredSet ? measuredSet : target.requestedSet) : (appliedSet === false && measuredSet ? measuredSet : item.setNum);
      perSkill.push({
        skillName,
        unavailableReason: `not enabled on weapon set ${setLabel}`,
      });
    }
    const pairResult = { perSkill };
    if (target.requestedSet) {
      pairResult.requestedWeaponSet = target.requestedSet;
      if (appliedSet === false) {
        pairResult.weaponSetApplied = false;
        if (measuredSet) {
          pairResult.measuredWeaponSet = measuredSet;
          // Ensure a skill locked to another weapon set is never labeled as measured on `measuredSet`.
          pairResult.perSkill = perSkill.map(entry => {
            if (entry?.unavailableReason) return entry;
            if (!isSkillEnabledOnWeaponSet(build, entry.skillName, measuredSet)) {
              return { skillName: entry.skillName, unavailableReason: `not enabled on weapon set ${measuredSet}` };
            }
            return entry;
          });
        }
        pairResult.scenarioNote = measuredSet
          ? `Weapon set ${target.requestedSet} is not available on this build; showing weapon set ${measuredSet} numbers.`
          : `Weapon set ${target.requestedSet} is not available on this build; showing the saved setup numbers.`;
      } else {
        pairResult.activeWeaponSet = target.requestedSet;
        pairResult.measuredWeaponSet = measuredSet || target.requestedSet;
      }
    }
    return pairResult;
  }

  const options = { ...baseOptions };
  let measuredRequestedSet = false;
  if (target.requestedSet) {
    if (unavailableSet) {
      options.weaponSet = target.requestedSet;
    } else if (!target.name) {
      const groupIdx = selectRequestedWeaponSetGroup(build, target.requestedSet, baseOptions.selectedSkillGroups);
      if (groupIdx) {
        options.selectedSkillGroups = [groupIdx];
        options.weaponSet = target.requestedSet;
        measuredRequestedSet = true;
      } else {
        delete options.weaponSet;
      }
    } else if (isSkillEnabledOnWeaponSet(build, target.name, target.requestedSet)) {
      options.weaponSet = target.requestedSet;
      measuredRequestedSet = true;
    } else {
      delete options.weaponSet;
    }
  }

  const reply = await engine.queryPobData(build.rawXml, { characterName: name, queryType: 'stats', ...options });
  const latest = getConfig();
  if (latest?.askAiUsePob !== true || latest.slimMode === true) return null;
  if (target.name && (!reply?.ok || (measuredName(reply.measuredSkill) !== measuredName(target.name) && measuredName(reply.matchedTrigger) !== measuredName(target.name)))) return { error: 'unsupported_query' };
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
  if (target.requestedSet) {
    const actualSet = measuredSetOf(reply);
    result.requestedWeaponSet = target.requestedSet;
    if (reply.weaponSetApplied === false || target.requestedSet > Number(reply.weaponSetCount) ||
        measuredRequestedSet && actualSet && actualSet !== target.requestedSet) {
      result.weaponSetApplied = false;
      if (actualSet) result.measuredWeaponSet = actualSet;
      result.scenarioNote = actualSet
        ? `Weapon set ${target.requestedSet} is not available on this build; showing weapon set ${actualSet} numbers.`
        : `Weapon set ${target.requestedSet} is not available on this build; showing the saved setup numbers.`;
    } else if (measuredRequestedSet) {
      result.activeWeaponSet = target.requestedSet;
      result.measuredWeaponSet = actualSet || target.requestedSet;
    } else {
      // The saved skill was queried without a set override. Its numbers
      // cannot verify the set that the player requested.
      result.weaponSetApplied = false;
      if (actualSet) result.measuredWeaponSet = actualSet;
      result.scenarioNote = `No enabled skill could be selected for weapon set ${target.requestedSet}; these are the saved setup numbers.`;
    }
  }
  return result;
}

function snapshotText(snapshot) {
  if (Array.isArray(snapshot?.perSkill) && snapshot.perSkill.length) {
    const lines = snapshot.perSkill
      .map(entry => {
        if (entry?.unavailableReason) {
          return `${entry.skillName}: ${entry.unavailableReason}`;
        }
        if (entry?.metricKey && Number.isFinite(entry?.value)) {
          return `${entry.skillName} ${entry.metricLabel}: ${entry.value}`;
        }
        const isAvg = entry?.metricLabel === 'Avg Hit';
        const val = isAvg ? entry.averageDamage : entry?.dps;
        if (!Number.isFinite(val)) return '';
        return `${entry.skillName} ${isAvg ? 'Average hit' : 'DPS'}: ${val}`;
      })
      .filter(Boolean)
      .join('; ');
    if (!lines) return '';
    if (snapshot.scenarioNote) return `${lines} (${snapshot.scenarioNote})`;
    if (snapshot.requestedWeaponSet) return `${lines} (weapon set ${snapshot.activeWeaponSet || snapshot.requestedWeaponSet})`;
    return lines;
  }
  const stats = Object.entries(STATS).filter(([key]) => Number.isFinite(snapshot?.[key]) &&
    !(key === 'averageDamage' && snapshot.primaryMetricLabel === 'Avg Hit' && snapshot.combinedDps === snapshot.averageDamage)).map(([key, label]) =>
    (key === 'combinedDps' ? snapshot.primaryMetricLabel === 'Avg Hit' ? 'Average hit' : 'DPS' : label) + ': ' + snapshot[key]).join('; ');
  const base = stats && snapshot?.measuredSkill ? 'Measured skill: ' + snapshot.measuredSkill + '; ' + stats : stats;
  if (!base) return '';
  if (snapshot?.activeWeaponSet) return `${base}; Weapon set: ${snapshot.activeWeaponSet}`;
  if (snapshot?.scenarioNote) return `${base} (${snapshot.scenarioNote})`;
  return base;
}

module.exports = { askSnapshot, snapshotText, skillTarget };

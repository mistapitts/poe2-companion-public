'use strict';

const plain = value => typeof value === 'string' ? value.replace(/[*_\x60]/g, '').trim().slice(0, 100) : '';
const key = value => plain(value).toLowerCase().replace(/\s+/g, ' ');
const escape = value => value.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
const core = [
  'Archmage', 'Projected Mirage', 'Combat Frenzy', 'Blasphemy', 'Arctic Armour', 'Wind Dancer', 'Ghost Dance', 'Grim Feast',
  'Raging Spirits', 'Overwhelming Presence', 'Convalescence', 'Withering Presence', 'Scavenged Plating',
];
const removable = /^(?:drop|remove|replace|swap|disable|unequip|unreserve|turn off|toggle)$/i;
const verb = '(?:get rid of|getting rid of|drop(?:ping)?|remov(?:e|ing)|replac(?:e|ing)|swap(?:ping)?|disabl(?:e|ing)|unequip(?:ping)?|unreserv(?:e|ing)|turn(?:ing)? off)';
const protection = /\b(?:Persistent|Spirit|Aura|Trigger)\b/i;
const gameSkills = require('./skill-level-types.json');
// Some persistent gems have no reservation metadata in saved XML.
const savedSpiritSkills = new Set([
  'archmage',
  'raging spirits',
  'overwhelming presence',
  'convalescence',
  'withering presence',
  'scavenged plating',
]);
const catalog = () => ({
  has: name => Object.hasOwn(gameSkills, name),
  get: name => savedSpiritSkills.has(name) ? { type: 'Spirit' } : undefined,
});
const lossName = row => key(typeof row === 'string' ? row : row?.skillName || row?.name || row?.activeSkill?.name);
const evidenceRows = value => Array.isArray(value) ? value : [];
const badEvidenceList = value => value != null && (!Array.isArray(value) || value.length > 0);

function affectedSkills(lookups, memory, build) {
  const skills = new Map(core.map(name => [key(name), name]));
  const hard = new Set();
  const types = new Map([['clarity', 'support'], ['clarity i', 'support'], ['clarity ii', 'support'], ['clarity iii', 'support']]);
  const add = name => { if (key(name)) skills.set(key(name), plain(name)); };
  const put = row => {
    if (!row || row.enabled === false || row.activeSkill?.enabled === false) return;
    const gem = typeof row.activeSkill === 'string' ? row.activeSkill : row.activeSkill?.name || row.measuredSkill;
    if (!gem || row.activeSkill?.isSupport === true) return;
    const known = catalog().get(key(gem));
    if (row.selected || Number(row.spiritReservation || row.spiritCost || row.spiritPercentCost || known?.spirit) > 0 ||
        protection.test(known?.type || '') ||
        row.isMetaGroup || row.triggeredSkills?.length || /^Herald of |^Cast on /i.test(gem) ||
        protection.test(String(row.kind || row.type || ''))) {
      add(gem);
      for (const child of evidenceRows(row.triggeredSkills)) add(child);
    }
    for (const candidate of evidenceRows(row.gems)) if (candidate?.isSupport) types.set(key(candidate.name), 'support');
  };
  add(build?.mainSkillName);
  for (const name of evidenceRows(build?.selectedMainSkills)) add(name);
  for (const row of evidenceRows(build?.skills)) put(row);
  for (const lookup of lookups || []) {
    const data = lookup?.ok && lookup.data;
    const related = !lookup.character || !build?.characterName || key(lookup.character) === key(build.characterName);
    if (!data || typeof data !== 'object' || !related) continue;
    if (data.character?.mainSkillName) add(data.character.mainSkillName);
    const section = !Array.isArray(data.skills) && data.skills?.skills ? data.skills : data;
    for (const row of Array.isArray(section.headlessSkills) ? section.headlessSkills : []) put(row);
    for (const row of Array.isArray(section.skills) ? section.skills : []) put(row);
    if (lookup.tool === 'run_pob_query' && data.queryType === 'gems')
      for (const row of evidenceRows(data.results)) if (row?.isSupport === true) types.set(key(row.name), 'support');
    if (lookup.tool === 'run_pob_whatif' && evidenceRows(lookup.checkedGemChanges).length === 1)
      for (const name of evidenceRows(data.remainingSkills))
        if (key(name) && !types.has(key(name))) types.set(key(name), 'skill');
  }
  const activeMustKeepLines = typeof memory === 'string' ? (() => {
    const out = [];
    // Only extract Must keep: from the active Core Goals section (or unheaded standalone lines before any bracketed section/Question:).
    // Never extract from [ACTIVE BUILD DECISIONS], [Recent Unified Conversation History], retired decisions, or speaker lines.
    let inAllowedSection = true;
    for (const rawLine of memory.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (/^\[CORE CHARACTER GOALS\b/i.test(trimmed)) { inAllowedSection = true; continue; }
      if (/^\[[A-Z][^\]]*\]\s*$/.test(trimmed)) { inAllowedSection = false; continue; }
      if (/^Question:/i.test(trimmed)) { inAllowedSection = false; continue; }
      if (!inAllowedSection) continue;
      if (/^\s*(?:PLAYER|USER|COACH|ASSISTANT)\s*:/i.test(rawLine)) continue;
      if (/^\s*[-*]?\s*Recent retired decisions\b/i.test(rawLine) || /\(do not restore\)/i.test(rawLine)) continue;
      for (const m of rawLine.matchAll(/\bMust keep:\s*([^\r\n]{1,400})/gi)) out.push(m[1]);
    }
    return out;
  })() : [];
  const normalizeMustKeepPart = value => plain(value)
    .replace(/[’‘]/g, "'")
    .replace(/^(?:(?:always|please)\s+)?(?:i(?:'d|\s+would)\s+(?:really\s+|definitely\s+|always\s+|just\s+)?like\s+to\s+keep(?:\s+using)?|i\s+(?:(?:really|definitely|always|just)\s+)?(?:want|would like|need)\s+to\s+keep(?:\s+using)?|keep(?:\s+using)?|do not remove|don't remove|never drop|never remove|protect)\s+(?:my\s+|the\s+|our\s+)?/i, '')
    .replace(/^(?:my|the|our)\s+/i, '')
    .replace(/^coc\s*-\s*/i, '')
    .replace(/\s*[-–—:]\s*(?:(?:for|in|during|on)\s+)?(?:(?:my|the|our)\s+)?(?:main(?:\s+skill)?|clear(?:ing)?|maps?|mapping|boss(?:es|ing)?|damage|dps|single[- ]target|defense|defence|defences|survivability|mobility|sustain|survival|utility|mana|packs?|trash|crowds?|endgame|campaign|now|this\s+build)\b.*$/i, '')
    .replace(/\s+(?:for|in|during|on)\s+(?:clear(?:ing)?|maps?|mapping|boss(?:es|ing)?|damage|dps|single[- ]target|defense|defence|defences|survivability|mobility|sustain|survival|utility|mana|packs?|trash|crowds?|endgame|campaign|now|this\s+build)\b.*$/i, '')
    .replace(/[\s.!?…:;,'"]+$/g, '')
    .replace(/^[\s.!?…:;,'"]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const statWordList = '(?:(?:boss|clear|single[- ]target)\\s+)?(?:damage|dps|clear(?:ing)?|hits?|speed|cast\\s+speed|attack\\s+speed|chain(?:\\s+count)?|freeze|ignite|shock|chill|poison|bleed|impale|burn|radius|range|area|mana|cost|spirit|projectiles?|proj|bolts?|beams?|waves?|explosions?|crit(?:ical)?|setup|build|scaling|procs?|triggers?|duration|aoe|links?|gems?|uptime|feel|playstyle|single[- ]target|cooldown|cd|effect|buff|debuff|stacks?|dot)';
  const possessiveStatSuffixRe = new RegExp(`^([\\w' -]{2,60})'s\\s+${statWordList}\\b.*$`, 'i');
  const trailingStatRe = new RegExp(`^([\\w' -]{2,60})\\s+${statWordList}$`, 'i');
  const choices = [...activeMustKeepLines, build?.coreProfile?.mustKeep].filter(item => typeof item === 'string');
  for (const choice of choices) {
    const cleanedChoice = choice.replace(/[’‘]/g, "'").replace(/\([^)]{0,120}\)/g, ' ');
    const text = key(cleanedChoice).replace(/\bcoc\s*-\s*/g, 'coc ');
    for (const [name] of skills) {
      if (new RegExp(`(?<![\\w-])${escape(name)}(?![\\w-])`, 'i').test(text)) hard.add(name);
    }
    for (const part of cleanedChoice.split(/[;,&+/]|\band\b|\bor\b/gi)) {
      if (/^coc\s*-\s*/i.test(plain(part))) { add('Cast on Critical'); hard.add('cast on critical'); }
      const rawName = normalizeMustKeepPart(part);
      const isKnownFull = skills.has(key(rawName)) || catalog().has(key(rawName));
      if (isKnownFull) {
        add(rawName);
        hard.add(key(rawName));
        continue;
      }
      const statPossMatch = possessiveStatSuffixRe.exec(rawName);
      if (statPossMatch) {
        const stem = statPossMatch[1].trim();
        add(stem);
        hard.add(key(stem));
        continue;
      }
      const trailingStatMatch = trailingStatRe.exec(rawName);
      if (trailingStatMatch) {
        const stem = trailingStatMatch[1].trim();
        if (skills.has(key(stem)) || catalog().has(key(stem)) || /'s\b/i.test(stem)) {
          add(stem);
          hard.add(key(stem));
          continue;
        }
      }
      const stemMatch = /^([\w' -]{2,60}?)'s\s+\S/i.exec(rawName);
      if (stemMatch) {
        const stem = stemMatch[1].trim();
        if (skills.has(key(stem)) || catalog().has(key(stem))) {
          add(stem);
          hard.add(key(stem));
          continue;
        }
      }
      if (/^[\w' -]{2,60}$/.test(rawName)) { add(rawName); hard.add(key(rawName)); }
    }
  }
  for (const row of evidenceRows(build?.skills)) for (const gem of evidenceRows(row?.supports))
    if (gem?.name) types.set(key(gem.name), 'support');
  return { skills, hard, types };
}

function requestedByPlayer(question, target, types) {
  const text = String(question || '');
  if (!/\b(?:what if i|i (?:want to|plan to|am considering)|(?:can|should|could) i|compare|evaluate)\b/i.test(text)) return false;
  return candidates(text, [], new Map([[key(target), target]]), types).length > 0;
}

function candidates(answer, changes, skills, types) {
  const chosen = new Map();
  const note = (target, replacement, goal) => {
    const name = skills.get(key(target));
    if (name && !chosen.has(key(name))) chosen.set(key(name), { target: name, replacement: plain(replacement), goal: plain(goal) });
  };
  for (const row of Array.isArray(changes) ? changes : []) {
    if (row && removable.test(plain(row.action)) && !(key(row.action) === 'toggle' && row.enabled !== false))
      note(row.target, /^(?:replace|swap)$/i.test(plain(row.action)) ? row.replacement : '', row.goalStat);
  }
  const text = String(answer || '').replace(/[*_\x60]/g, '').replace(/[’‘]/g, "'").slice(0, 190_000);
  const articles = '(?:(?:out|both|my|your|our|their|the|active|current|aura|skill)[ \\t]+){0,5}';
  const negated = /\b(?:(?:rather|instead) than|instead of|without|avoid|against|never|not|no (?:need|reason)|(?:should|would|could|must|do|does|did|can|is|was|need)n['’]t)(?:\s+(?:really|simply|necessarily|actually|just|ever|need|want|recommend|suggest|advise|consider|considering|try|have|be|to|you))*\s*$/i;
  for (const sentence of text.split(/[\r\n;!?]|[.](?=\s|$)/)) {
    for (const [name] of skills) {
      const pattern = new RegExp('\\b(?:(' + verb + ')\\s+' + articles + '(' + escape(name) +
        ')(?![\\w-])|(turn(?:ing)?)\\s+' + articles + '(' + escape(name) + ')\\s+off\\b)', 'gi');
      const list = new RegExp('\\b' + verb + '\\s+(?:both\\s+)?(' + [...skills.keys()].map(escape).join('|') + ')\\s+(?:and|or)\\s+' + articles + '(' + escape(name) + ')(?![\\w-])', 'gi');
      const hits = [...sentence.matchAll(pattern), ...[...sentence.matchAll(list)].map(hit => Object.assign([hit[0], 'remove', hit[2]], { index: hit.index }))];
      for (const hit of hits) {
        const lead = sentence.slice(0, hit.index);
        const tail = sentence.slice(hit.index + hit[0].length);
        if (negated.test(lead) || /\b(?:do not|don't|never|not worth)\b[^,]{0,70}$/i.test(lead) ||
            /^\s+(?:would|will|is|was) (?:be )?(?:a mistake|not worth it|a bad idea)\b/i.test(tail) || /(?:^|[:,])\s*if\s+(?:you|i|we)\s*$/i.test(lead) ||
            /^(?:'s\b|\s+(?:supports?\b|(?:gem\s+)?(?:level|quality|damage|dps)\b|(?:staff|wand|bow|spear|mace|crossbow|weapon|gear)\b|(?:into|to)\s+(?:your\s+)?weapon\s+set\b))/i.test(tail)) continue;
        const change = key(hit[1] || hit[3]);
        const proposed = /^\s+(for|with|into|to)\s+([^,.:;!?()]{1,65})/i.exec(tail);
        let replacement = '';
        if (proposed) {
          const gemName = value => catalog().has(key(value)) || types?.has(key(value)) || skills.has(key(value)) ||
            /^herald of (?:ash|ice|thunder|blood|plague)$/i.test(value);
          const whole = plain(proposed[2]);
          const value = gemName(whole) ? whole : whole.replace(/\s+(?:to|for|because|if|so|and)\s+.*$/i, '');
          if ((proposed[1].toLowerCase() !== 'to' || /^(?:swap|replac)/i.test(change)) && gemName(value)) replacement = value;
        }
        note(hit[2] || hit[4], replacement, proposed?.[2]);
      }
    }
  }
  return [...chosen.values()];
}

function tradeOffProof(candidate, lookups, { mana = false, characterName = '' } = {}) {
  const target = key(candidate.target), replacement = key(candidate.replacement);
  const baselines = (lookups || []).filter(row => row?.ok && row.tool === 'get_character_stats' &&
    (!row.character || (characterName && key(row.character) === key(characterName))) &&
    /^[a-f0-9]{64}$/.test(row.data?.measurementKey || ''));
  return (lookups || []).some(row => {
    if (!row?.ok || row.tool !== 'run_pob_whatif' || (row.character && (!characterName || key(row.character) !== key(characterName)))) return false;
    const data = row.data;
    const bound = row.checkedGemChanges?.length === 1 && row.checkedGemChanges.some(edit =>
      key(edit.action) === 'swap' ? key(edit.replaceGemName) === target && key(edit.gemName) === replacement :
      !replacement && (key(edit.action) === 'remove' || (key(edit.action) === 'toggle' && edit.enabled === false)) && key(edit.gemName) === target);
    if (!bound || !data || (row.legacyMeasured !== true && !baselines.some(baseline => baseline.data.measurementKey === data.measurementKey)) ||
        data.notApplied || data.partiallyApplied || badEvidenceList(data.unappliedReasons) || badEvidenceList(data.unapplied) || badEvidenceList(data.unrecognizedMods) || badEvidenceList(data.lostTriggers)) return false;
    if (!Array.isArray(data.lostSkills) || !data.lostSkills.some(name => key(name) === target)) return false;
    if (replacement && !evidenceRows(data.remainingSkills).some(name => key(name) === replacement)) return false;
    const spiritFit = Number.isFinite(data.after?.spiritUnreserved) ? data.after.spiritUnreserved >= 0 : data.after?.spiritShortfall === 0;
    const comparable = evidenceRows(data.perSkill).some(skill => typeof skill?.metricLabel === 'string' &&
      Number.isFinite(skill.before ?? skill.dpsBefore) && Number.isFinite(skill.after ?? skill.dpsAfter));
    const removalMeasured = evidenceRows(data.removedSkillGroups).some(skill =>
      (lossName(skill) === target || evidenceRows(skill?.removedGemNames).some(name => key(name) === target)) &&
      typeof skill.metricLabel === 'string' && Number.isFinite(skill.before ?? skill.dpsBefore));
    if (!spiritFit || !comparable || !removalMeasured) return false;
    const balance = data.manaSustainDelta || data.manaDelta;
    return !mana || (Number.isFinite(balance?.netBefore) && Number.isFinite(balance?.netAfter) &&
      balance.netAfter > balance.netBefore && balance.netAfter >= 0);
  });
}

// Public has no editable-guide UI. Where an adapter supplies structured edits,
 // retain named/ID-mapped safe edits and keep ambiguous destructive commands inert.
function panelTarget(row, build) {
  const ref = String(row.group_ref || '').trim();
  if (!/^grp_/i.test(ref)) return ref;
  const group = (build?.skills || []).find(skill => [skill?.id, skill?.groupId, skill?.groupRef].includes(ref));
  return group?.activeSkill?.name || '';
}
function panelChanges(panelTurn, build) {
  return evidenceRows(panelTurn?.commands).flatMap(row => {
    if (row?.tool !== 'update_skill_group') return [];
    const target = panelTarget(row, build);
    if (!target) return [];
    if (row.op === 'remove_group') return [{ action: 'remove', target }];
    if (row.op === 'set_active_gem') return [{ action: 'replace', target, replacement: row.gem_name }];
    if (row.op === 'set_gem_stats' && row.enabled === false && (!row.gem_name || key(row.gem_name) === key(target)))
      return [{ action: 'disable', target }];
    return [];
  });
}
function retainCoachPanelEdits(panelTurn, check, build) {
  if (!panelTurn) return panelTurn;
  const withheld = new Set(evidenceRows(check.targets).map(key));
  const held = [], commands = [];
  for (const row of evidenceRows(panelTurn.commands)) {
    const target = key(panelTarget(row, build));
    const destructive = row?.tool === 'update_skill_group' && (row.op === 'remove_group' || row.op === 'set_active_gem' ||
      (row.op === 'set_gem_stats' && row.enabled === false && (!target || !row.gem_name || target === key(row.gem_name))));
    if (destructive && (!target || withheld.has(target))) held.push(row);
    else commands.push(row);
  }
  return { ...panelTurn, commands, ...(held.length ? { heldSkillEdits: held } : {}) };
}
function checkCoachTradeOff({ answer, changes, question = '', lookups = [], memory = '', build = null, panelTurn } = {}) {
  const { skills, hard, types } = affectedSkills(lookups, memory, build);
  const proposals = candidates(answer, [...(Array.isArray(changes) ? changes : []), ...panelChanges(panelTurn, build)], skills, types);
  const warnings = [];
  for (const proposal of proposals) {
    const { target, replacement } = proposal;
    const mana = /\b(?:mana|sustain|regeneration|regen|leech)\b/i.test(question + ' ' + answer + ' ' + proposal.goal);
    const explicit = requestedByPlayer(question, target, types);
    let code, caveat, lookup;
    if (replacement && (catalog().get(key(replacement))?.support || types.get(key(replacement)) === 'support' || /^clarity(?:\s+(?:i|ii|iii))?(?:\s|$)/i.test(replacement))) {
      code = 'SUPPORT_CANNOT_REPLACE_SKILL';
      caveat = 'Keep ' + target + '. ' + replacement + ' is a support gem, not a replacement for that skill.';
    } else if (hard.has(key(target)) && !explicit) {
      code = 'PROTECTED_SKILL';
      caveat = 'Keep ' + target + '. It is on your Must Keep list.';
    } else if (!explicit) {
      code = 'PROTECTED_SKILL';
      caveat = 'Keep ' + target + ' for now. Removing it is not a checked upgrade.';
    } else if (!tradeOffProof(proposal, lookups, { mana, characterName: build?.characterName || '' })) {
      code = 'TRADE_OFF_NOT_PROVEN';
      caveat = 'Keep ' + target + ' for now. The comparison does not establish that the change ' +
        (mana ? 'covers the mana cost and improves mana recovery' : 'is a safe improvement') +
        ' without losing a skill, a trigger, or more Spirit than you have.';
      const gemChanges = replacement ? [{ action: 'swap', skillGroupName: target, replaceGemName: target, gemName: replacement }] :
        [{ action: 'remove', skillGroupName: target, gemName: target }];
      const alreadyTried = lookups.some(row => row.tool === 'run_pob_whatif' &&
        row.checkedGemChanges?.some(edit => key(edit.replaceGemName || edit.gemName) === key(target)));
      if (!alreadyTried) lookup = { tool: 'run_pob_whatif', gemChanges };
    }
    if (caveat) warnings.push({ target, code, caveat, lookup });
  }
  if (!warnings.length) return { blocked: false };
  const caveat = warnings.map(item => item.caveat).join('\n\n');
  return { blocked: true, code: warnings[0].code, targets: warnings.map(item => item.target),
    caveat, answer: [answer, caveat].filter(Boolean).join('\n\n'), lookup: warnings.find(item => item.lookup)?.lookup };
}

module.exports = { checkCoachTradeOff, tradeOffProof, retainCoachPanelEdits };

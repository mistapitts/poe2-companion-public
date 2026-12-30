// The same Ask AI math eligibility for the renderer and the Hub.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.POE2_ASK_ROUTING = factory();
})(globalThis, function () {
  'use strict';

  function route(question) {
    const q = String(question || '');
    if (/\boil barrage\b/i.test(q)) return 'Oil Barrage';
    if (/\b(?:galvanic|shockburst) shards\b|siege crossbow/i.test(q)) return 'Shockburst Shards';
    if (/blasphemy|temporal chains/i.test(q)) return 'Temporal Chains';
    if (/forgemark|whittling/i.test(q)) return 'Forgemark';
    if (/perfect (?:orb|transmut|augment)|gloves?.*melee skills/i.test(q)) return 'Gloves';
    if (/eldritch battery|everlasting gaze/i.test(q)) return 'Eldritch Battery';
    if (/flame breath|dangerous blossom/i.test(q)) return 'Flame Breath';
    if (/\b(?:cannot chain|can(?:not)? (?:\w+ ){1,5}(?:chain|pierce|fork|ricochet)|skill flags?|projectile flags?|chain off terrain)\b/i.test(q)) return 'skill flags';
    if (/\b(?:if i (?:have|had)|base (?:damage|value) of|no (?:build|character)|without (?:a )?(?:build|character))\b/i.test(q) && /\d/.test(q)) return 'formula';
    if (/\b(?:hypothetical(?:ly)?|suppose|assuming|imagine)\b/i.test(q)) return 'formula';
    return '';
  }

  const STAT = /\b(?:stat\w*|armou?r|evasion|accuracy|hit chance|crit\w*|life|es|energy shield|mana|spirit|damage|dps|resist\w*|defen[cs]\w*|attribute\w*|strength|dexterity|intelligence|speed|block|ward|leech|regen\w*|effective hit pool|ehp)\b/i;
  const SNAPSHOT_STAT = /\b(?:armou?r|evasion|(?:attack )?accuracy|hit chance|crit(?:ical)?(?: (?:hit|strike))? chance|life|es|energy shield|mana|spirit|(?:average hit|damage|dps)|resist\w*|strength|dexterity|intelligence|(?:attack |cast |skill )?speed|block(?: chance)?|effective hit pool|ehp)\b/i;
  const SUBJECT = /\b(?:my|mine|on (?:this|the) (?:saved|imported|current) (?:build|character))\b|\b(?:how much|how many|what)\b[^?]{0,65}\b(?:do i (?:have|do|deal)|am i (?:doing|dealing))\b|\bam i\b[^?]{0,45}\b(?:resist\w*|capped|overcapped)\b|\bwhat if i\b[^?]{0,55}\b(?:allocate|unallocate|swap|remove|equip|add)\b/i;
  const isBuildComparison = q => /\b(?:compar(?:e|ing|ison)|versus|vs|diff(?:erences?)?)\b/i.test(q) &&
    /\b(?:my\s+(?:(?:current|active|loaded|imported|equipped|saved)\s+)?(?:builds?|characters?|saves?)|saved\s+(?:builds?|characters?|saves?)|my\s+(?:gear|passives|skills|stats)\s+(?:with|against|to))\b/i.test(q);
  const needsCoachAdvice = input => {
    const q = String(input || '').trim();
    if (campaignOrVendor.test(q)) return false;
    if (isBuildComparison(q)) return true;
    if (/^how\s+(?:do|can|could|should)\s+i\s+(?:get|improve|keep)\b/i.test(q) &&
        /\b(?:my permanent minions?\b[^?]{0,45}\b(?:more|better|higher)\s+(?:damage|dps)|my\b[^?]{0,35}\bpermanent uptime\b[^?]{0,35}\bmy\b[^?]{0,15}\bflask)\b/i.test(q)) return true;
    return /\bmy\s+(?:(?:(?:current|active|loaded|imported|equipped)\s+)?build|character|gear|weapon|passives?|tree|(?:next )?passive point)\b/i.test(q)
      && /\b(?:faster|upgrad\w*|improve|avoid|survive|what should|where should|which|optimi[sz]\w*)\b/i.test(q);
  };
  const campaignOrVendor = /^(?:(?:which|what)\s+(?:quest|vendor)\b|(?:where|how)\s+(?:do|can|could|should)\s+i\s+(?:get|obtain|unlock|claim|find)\s+(?:(?:my|the|a)\s+)?(?:\+?\d+%\s+)?permanent\s+(?:\+?\d+%\s+)?(?:(?:(?:maximum|max)\s+)?(?:mana|life|spirit|energy shield)|(?:(?:fire|cold|lightning|chaos|elemental|all|maximum|max)\s+){0,2}resistances?|stun threshold|movement speed|attributes?|strength|dexterity|intelligence|passive(?: skill)? points?|bonuses?|rewards?|buffs?)\b|where\s+(?:do|can|could|should)\s+i\s+(?:respec|refund|salvage|buy)\b)/i;
  const isGeneralQuestion = q => campaignOrVendor.test(String(q || '').trim()) || !SUBJECT.test(q)
      && /^(?:where\b|who\b|(?:which|what)\s+(?:quest|vendor|boss)\b|how (?:do|can|could|should) i (?:dodge|beat|fight|defeat|kill|clear|avoid|counter|unlock|buy|find|get|obtain|claim)\b)/i.test(String(q || '').trim());

  function needsCharacterMath(question) {
    const q = String(question || '');
    const topic = route(q);
    const actualSkillStat = ['Oil Barrage', 'Shockburst Shards', 'Temporal Chains', 'Flame Breath', 'Eldritch Battery'].includes(topic)
      && /\b(?:my|equipped|saved|imported)\b/i.test(q) && /\b(?:dps|total mana|total es|reserved spirit|average hit)\b/i.test(q)
      && !/\b(?:chain(?:s|ed|ing)?|ricochet|prefix|hypothetical|suppose|assuming)\b|\d+\s*%/i.test(q.replace(/\btemporal chains\b/gi, ''));
    if ((topic && !actualSkillStat) || /\b(?:recommend|optimi[sz]e|best build|what should i|should i (?:use|equip|take|swap)|upgrade my|build advice|how (?:do|can|could) i (?:get|gain|increase|improve|raise|stack) more)\b/i.test(q)) return false;
    return !isGeneralQuestion(q) && !needsCoachAdvice(q) && SUBJECT.test(q) &&
      (STAT.test(q) || /\b(?:average hit|simulat\w*|measure|what if|swap|allocate|unallocate|add|remove|equip|capped)\b/i.test(q));
  }

  const supportsSnapshot = question => needsCharacterMath(question) && SNAPSHOT_STAT.test(question) &&
    !/\b(?:swaps?|if i|equip|unallocate|remove|would|change|replace|ward|leech|regen\w*|enough)\b/i.test(question);
  const triggerNames=new Map([
    ['cast on critical','coc'],['cast on critical strike','coc'],['cast on freeze','cof'],
    ['cast on shock','cos'],['cast on ignite','coi'],['cast on dodge','cod'],
    ['cast on elemental ailment','coea'],['cast on minion death','comd'],
    ['cast when stunned','cws'],['cast when damage taken','cwdt'],['cast while channelling','cwc'],
  ]);
  const triggerCodes=new Map([...triggerNames].map(([name,code])=>[code,name]));
  const triggerKey=name=>triggerNames.get(name) || name;
  const skillKey=value=>typeof value==='string' ? value.normalize('NFKC').trim().toLowerCase()
    .replace(/[’‘']/g,'').replace(/\s+/g,' ').replace(/\s*\(\s*group\s+\d+\s*\)$/,'')
    .replace(/^(?:re)?load /,'').replace(/ (?:minion|totem|trap)$/,'') : '';
  function skillLabel(value) {
    const name=skillKey(value);
    const arrow=name.split(/\s*(?:->|→)\s*/);
    if (arrow.length===2) return triggerKey(arrow[0])+' → '+arrow[1];
    const suffix=/^(.+?)\s*\(([^()]+)\)$/.exec(name);
    return suffix && (triggerNames.has(suffix[2]) || triggerCodes.has(suffix[2]))
      ? triggerKey(suffix[2])+' → '+suffix[1] : name;
  }

  // A group label is a fallback for missing detail. It cannot re-enable a
  // disabled socket, or let an unrelated skill in the same trigger answer.
  function skillQueryTarget(skills, requested) {
    const target=skillLabel(requested);
    const [trigger,payload]=target.split(' → ');
    const index=/\(\s*group\s+(\d+)\s*\)\s*$/i.exec(requested || '')?.[1];
    const aliases=new Set([target]);
    const wanted=payload ? payload.split(/\s*,\s*/) : [target];
    // PoB accepts an arrow selector for long trigger names and triggers
    // without a built-in abbreviation.
    const suffix=payload && /^(.+?)\s*\(([^()]+)\)$/.exec(skillKey(requested));
    const fullName=suffix && (triggerNames.has(suffix[2]) ? suffix[2] :
      ['cws','cwdt','cwc'].includes(trigger) ? triggerCodes.get(trigger) : '');
    const selector=fullName ? fullName+' → '+payload+(index?' (Group '+index+')':'') : requested;
    const namesOf=gem=>[gem,gem?.name,gem?.displayName,gem?.grantedEffect?.name,gem?.grantedEffect].map(skillLabel).filter(Boolean);
    const unavailable=gem=>gem?.enabled===false || Array.isArray(gem?.weaponSets) && !gem.weaponSets.length;
    let disabled=false, count=0;
    for (const group of Array.isArray(skills) ? skills : []) {
      if (!group || group.pendingNoteOnly || index && Number(group.index ?? group.socketGroupIndex)!==Number(index)) continue;
      const labels=[group.displayLabel,group.displayName,group.name].map(skillLabel).filter(Boolean);
      const rows=[group.activeSkill,...[group.gems,group.otherActiveGems,group.triggeredSkills].flatMap(list=>Array.isArray(list)?list:[])]
        .filter(gem=>gem && !gem.isSupport);
      const heads=namesOf(group.activeSkill).map(triggerKey);
      const composite=[...labels,...heads].find(label=>label.startsWith(trigger+' → '));
      if (payload && !heads.includes(trigger) && !composite) continue;
      const listed=new Set([...labels,...rows.filter(gem=>typeof gem==='string').map(skillLabel),
        ...(composite ? composite.split(' → ')[1].split(/\s*,\s*/) : [])]);
      const sockets=rows.filter(gem=>typeof gem==='object').map(gem=>({gem,names:namesOf(gem)}));
      const matches=wanted.map(name=>sockets.filter(row=>row.names.includes(name)));
      if (wanted.some((name,i)=>!matches[i].length && !listed.has(name))) continue;
      const needsHead=payload && heads.includes(trigger) || !matches[0].length && labels.includes(target);
      if (unavailable(group) || needsHead && unavailable(group.activeSkill) ||
          Array.isArray(group.activeSkill?.weaponSets) && !group.activeSkill.weaponSets.length ||
          matches.some(copies=>copies.length && copies.every(row=>unavailable(row.gem)))) {
        disabled=true;
        continue;
      }
      count++;
      if (wanted.length===1) {
        aliases.add(wanted[0]);
        for (const {gem,names} of matches[0]) {
          if (!unavailable(gem)) for (const name of names) aliases.add(name);
        }
        if (!payload && heads.length && triggerNames.has(skillKey(group.activeSkill?.name || group.activeSkill)))
          aliases.add(heads[0]+' → '+target);
      }
    }
    // Stats also accepts generic character/stat searches. Everything else
    // names a skill and must never fall back to the current selection.
    const generic=/^(?:(?:current|character|player|build|all|my|total|base|full|general|first|second|defensive|offensive)\s+)*(?:stats?|sample|defen[cs]es?|offen[cs]e|attributes?|str|dex|int|strength|dexterity|intelligence|life|mana|spirit|es|ehp|energy\s*shield|armou?r|evasion|fire|cold|lightning|chaos|elemental|(?:fire|cold|lightning|chaos|elemental)?\s*res(?:ist(?:ances?)?)?|dps|combined\s*dps|damage|average\s*hit|crit(?:ical)?\s*(?:strike\s*)?chance|speed|block|accuracy|level)$/i;
    return {count,selector,disabled:disabled && !count,missing:!count && Boolean(target) && !generic.test(target),matches(result) {
      const measured=skillLabel(result?.measuredSkill);
      return Boolean(count && target && measured) && (aliases.has(measured) || !payload && skillLabel(result.matchedTrigger)===target ||
        wanted.length>1 && skillLabel(result.matchedTrigger)===target && wanted.includes(measured));
    }};
  }

  return { skillQueryTarget, route, isGeneralQuestion, isBuildComparison, needsCoachAdvice, needsCharacterMath, supportsSnapshot };
});

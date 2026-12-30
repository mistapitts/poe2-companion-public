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
  // The socketed gem and its PoB granted effect can have different names.
  // Keep aliases scoped to the matching gem, never an unrelated group member.
  function skillQueryTarget(skills, requested) {
    const key=value=>typeof value==='string' ? value.normalize('NFKC').trim().toLowerCase()
      .replace(/[’‘']/g,'').replace(/\s+/g,' ').replace(/\s*\(\s*group\s+\d+\s*\)$/,'')
      .replace(/^(?:re)?load /,'').replace(/ (?:minion|totem|trap)$/,'') : '';
    const target=key(requested);
    const index=/\(\s*group\s+(\d+)\s*\)\s*$/i.exec(requested || '')?.[1];
    const aliases=new Set([target]);
    let disabled=false, count=0;
    for (const group of Array.isArray(skills) ? skills : []) {
      if (!group || group.pendingNoteOnly || index && Number(group.index ?? group.socketGroupIndex)!==Number(index)) continue;
      let enabled=false, disabledMatch=false;
      const matches=(gem,labels=[])=>{
        // A duplicate display or trigger label cannot re-enable a disabled socket.
        if (gem?.isSupport || disabledMatch) return;
        const names=[gem,gem?.name,gem?.displayName,gem?.grantedEffect?.name,gem?.grantedEffect,...labels].map(key).filter(Boolean);
        if (!names.includes(target)) return;
        if (group.enabled===false || gem?.enabled===false || Array.isArray(gem?.weaponSets) && !gem.weaponSets.length ||
            Array.isArray(group.weaponSets) && !group.weaponSets.length) { disabledMatch=true; disabled=true; return; }
        enabled=true;
        for (const name of names) aliases.add(name);
      };
      const rows=[group.activeSkill,...[group.gems,group.otherActiveGems,group.triggeredSkills].flatMap(list=>Array.isArray(list)?list:[])];
      for (const gem of rows) if (gem && typeof gem==='object') matches(gem);
      if (!enabled) {
        matches(group.activeSkill,[group.displayLabel,group.displayName,group.name]);
        for (const gem of rows) if (typeof gem==='string') matches(gem);
      }
      if (enabled) count++;
    }
    return {count,disabled:disabled && !count,matches(result) {
      const measured=key(result?.measuredSkill);
      return Boolean(target && measured) && (aliases.has(measured) || key(result.matchedTrigger)===target);
    }};
  }

  return { skillQueryTarget, route, isGeneralQuestion, isBuildComparison, needsCoachAdvice, needsCharacterMath, supportsSnapshot };
});

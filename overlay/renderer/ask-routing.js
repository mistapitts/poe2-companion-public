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

  function needsCharacterMath(question) {
    const q = String(question || '');
    const topic = route(q);
    const actualSkillStat = ['Oil Barrage', 'Shockburst Shards', 'Temporal Chains', 'Flame Breath', 'Eldritch Battery'].includes(topic)
      && /\b(?:my|equipped|saved|imported)\b/i.test(q) && /\b(?:dps|total mana|total es|reserved spirit|average hit)\b/i.test(q)
      && !/\b(?:chain(?:s|ed|ing)?|ricochet|prefix|hypothetical|suppose|assuming)\b|\d+\s*%/i.test(q.replace(/\btemporal chains\b/gi, ''));
    if ((topic && !actualSkillStat) || /\b(?:recommend|optimi[sz]e|best build|what should i|should i (?:use|equip|take|swap)|upgrade my|build advice|how (?:do|can|could) i (?:get|gain|increase|improve|raise|stack) more)\b/i.test(q)) return false;
    return /\b(?:my|mine|i|me|saved|imported|equipped|current build|character|pob2?)\b/i.test(q) &&
      /\b(?:stat\w*|armou?r|evasion|accuracy|hit chance|crit\w*|life|es|energy shield|mana|spirit|damage|dps|resist\w*|defen[cs]\w*|attribute\w*|strength|dexterity|intelligence|speed|block|ward|leech|regen\w*|simulate|measure|what if|swap|add|remove|allocate|unallocate|socket|equip|effective hit pool|ehp)\b/i.test(q);
  }

  const supportsSnapshot = question => needsCharacterMath(question) &&
    !/\b(?:swaps?|if i|equip|unallocate|remove|would|change|replace)\b/i.test(question);
  return { route, needsCharacterMath, supportsSnapshot };
});

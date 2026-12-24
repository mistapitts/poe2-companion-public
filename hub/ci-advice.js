const { isLifeCentricTradeStat, resolveTradeStatFilter, isUniqueItemCard } = require('./pob-parser');

// Chaos Inoculation (CI) locks Maximum Life at 1 and makes the character immune to Chaos damage, so advice to invest
// in Life or Chaos Resistance is wrong for it, while refunding, avoiding or explaining those stats is fine.
// Each sentence is read as words: find every Life / Chaos Resistance mention, the verb that governs it and the
// negations around that verb, then score the mention +1 (told to invest), -1 (told not to) or 0 (only described).
const wordSet = (words) => new Set(words.trim().split(/\s+/));

const CI_VERB_CLASSES = {
  invest: `take get grab allocate path spec invest stack roll craft add buy purchase keep retain maintain preserve use equip
    wear run carry bring socket resocket slot put place insert install prioritize prioritise focus aim look seek hunt find
    want need require boost scale increase raise improve upgrade maximize maximise gain grant give provide offer regen
    regenerate leech recover recoup restore consider try recommend suggest advise pick choose select go cap build pump bump
    push anoint value love start include benefit enjoy rely depend emphasize emphasise favor favour chase grow ensure balance
    obtain acquire collect pursue secure lean embrace regain fill enchant imbue apply weight unlock earn worry care squeeze trust
    prefer tick enable save pull drag target travel route reroute reach land hold fix double overcap shore replenish sustain cover handle feed refill
    exalt slam press drink guarantee`,
  divest: `refund unallocate deallocate unspec remove drop skip avoid ignore sell vendor ditch dump strip scour annul cut trim
    shed lose unsocket unequip forget neglect disregard sacrifice abandon eliminate purge discard toss omit exclude reject
    deprioritize deprioritise overlook underestimate free pass bench salvage disenchant unslot whittle wipe erase delete
    recycle scrap shelve stash retire offload uncheck untick deselect unselect disable hide undo revert withdraw surrender
    relinquish subtract scratch`,
  beat: 'beat outperform outclass outvalue outweigh outscale outshine trump',
  sink: 'fall dip sink',
  swap: `replace swap turn trade exchange switch convert transition shift move transfer pivot migrate respec reallocate reroll
    change recombine recomb reassign overwrite`,
  neutral: `explain know remember note mean say show see check compare calculate lock set lower reduce shred penetrate curse
    hit deal spend cost treat track display read list mention describe understand question wonder tell think believe claim
    leave`,
  waste: 'waste squander overinvest overstack',
  lack: 'lack miss',
  aspect: 'stop quit cease resist refuse hesitate fail regret',
};
const CI_IRREGULAR_VERBS = {
  took: 'take', taken: 'take', got: 'get', gotten: 'get', bought: 'buy', kept: 'keep', sold: 'sell', gave: 'give',
  given: 'give', chose: 'choose', chosen: 'choose', sought: 'seek', found: 'find', ran: 'run', wore: 'wear', worn: 'wear',
  grew: 'grow', grown: 'grow', lost: 'lose', left: 'leave', held: 'hold', went: 'go', built: 'build', brought: 'bring',
  forgot: 'forget', forgotten: 'forget', shown: 'show', said: 'say', spent: 'spend', told: 'tell', dealt: 'deal',
  beaten: 'beat', fell: 'fall', fallen: 'fall',
};
const CI_VERBS = (() => {
  const table = new Map();
  const add = (word, entry) => { if (!table.has(word)) table.set(word, entry); };
  for (const [cls, words] of Object.entries(CI_VERB_CLASSES)) {
    for (const base of wordSet(words)) {
      const stem = base.endsWith('e') ? base.slice(0, -1) : base;
      const iStem = /[^aeiou]y$/.test(base) ? `${base.slice(0, -1)}i` : null;
      const doubled = /[aeiou][bcdglmnprt]$/.test(base) ? base + (base.endsWith('c') ? 'c' : base.slice(-1)) : null;
      add(base, { base, cls, form: 'bare' });
      add(iStem ? `${iStem}es` : /(?:s|x|ch|sh|o)$/.test(base) ? `${base}es` : `${base}s`, { base, cls, form: 's' });
      add(iStem ? `${iStem}ed` : `${stem}ed`, { base, cls, form: 'ed' });
      add(`${stem}ing`, { base, cls, form: 'ing' });
      if (doubled) {
        add(`${doubled}ed`, { base, cls, form: 'ed' });
        add(`${doubled}ing`, { base, cls, form: 'ing' });
      }
    }
  }
  for (const [word, base] of Object.entries(CI_IRREGULAR_VERBS)) table.set(word, { ...table.get(base), form: 'ed' });
  return table;
})();

const CI_LIFE_WORDS = wordSet('life hp health hitpoints');
const CI_RES_WORDS = wordSet('res resist resists resistance resistances');
const CI_ELEMENT_WORDS = wordSet('fire cold lightning elemental ele all and or , max maximum');
const CI_DETERMINERS = wordSet('the a an your this that each every any my its these those');
const CI_AMOUNT_WORDS = wordSet(`max maximum flat increased increase more extra high higher highest some any the your big huge total
  additional bonus base all those these a an of % + much as lots plenty bit new existing current own my its their good better
  points point bigger large raw tier top`);
const CI_LIFE_NOUNS = wordSet(`regen regeneration leech leeching flask flasks recovery recoup roll rolls mod mods modifier modifiers
  prefix prefixes suffix suffixes affix affixes stat stats node nodes cluster clusters wheel wheels passive passives notable
  notables tattoo tattoos rune runes pool gain per second on kill hit hits block total rolled jewel jewels values numbers
  figures amounts section column line advice`);
const CI_NOT_PLAYER_LIFE_NOUNS = wordSet('cost costs bar bars orb orbs globe globes tap remnant remnants threshold saver saving changing span');
const CI_RES_REDUCTION_WORDS = wordSet('pen penetration penetrated shred reduction exposure curse curses debuff debuffs');
const CI_MINION_WORDS = wordSet(`minion minions spectre spectres zombie zombies skeleton skeletons companion companions pet pets totem
  totems golem golems summon summons ally allies offerings shade shades`);
const CI_ENEMY_WORDS = wordSet('enemy enemies monster monsters boss bosses mob mobs target targets foe foes opponent opponents corpse corpses');
const CI_OWNER_LINK_WORDS = wordSet(`'s with at are is on below under maximum max increased more extra higher % + to and damage of the from
  life all elemental fire cold lightning chaos res resist resistance resistances armour evasion speed missing remaining current little
  about around roughly nearly million billion`);
const CI_OWNER_VERBS = wordSet('have has had gain gains regain regains get gets lose loses regenerate regenerates recover recovers');
const CI_MINION_VERBS = wordSet('need needs want wants like likes require requires');
const CI_OWNER_ADJECTIVES = wordSet('all most many some both rare magic normal unique big tough hard strong act map pinnacle final other new raised');
const CI_NEGATORS = wordSet('not never nolonger no nothing nobody none hardly rarely without insteadof neither nor zero cannot barely');
const CI_BETWEEN_NEGATORS = wordSet('not never no nothing none neither zero nor without insteadof except excluding minus besides less fewer toomuch than unlike');
const CI_BAD_IDEA_WORDS = wordSet('mistake error wrong pointless useless unnecessary worthless foolish silly dangerous risky senseless harmful wasteful');
const CI_WORTHLESS_WORDS = wordSet(`useless wasted waste wasteful irrelevant pointless worthless dead locked fixed stuck covered handled
  solved trap overrated meaningless redundant unnecessary unneeded unwanted unhelpful inferior worse worst weak terrible bad awful mistake
  wrong error risky obsolete disabled gone impossible unusable forbidden banned moot optional overkill skippable ignorable
  replaceable refundable immune automatic harmful counterproductive fatal nothing bait tax leftover off out empty
  gone replacement removal weaker unused stray downgrade`);
const CI_WORTHWHILE_WORDS = wordSet(`important good great valuable worth worthwhile useful vital key essential necessary nice matter matters help
  helps strong best better priority mandatory recommended welcome crucial critical core ideal perfect excellent solid amazing
  king sense effective decent viable beneficial handy invaluable underrated concern keeps saves protects sustains first
  safer easier smoother tankier sturdier harmless strongest biggest greatest easiest fastest safest cheap affordable efficient
  stronger superior preferable improvement jump bargain minimum requirement
  comfortable manageable survivable sturdy tanky durable`);
// "The best prefix is life" recommends it, "one prefix is life" only describes an item.
const CI_GOAL_WORDS = wordSet(`best biggest strongest greatest easiest fastest safest simplest cheapest next first top main key priority goal aim
  target fix answer solution upgrade focus step need want missing win bet pick choice option recommendation suggestion move what`);
// These describe how a stat behaves, so they only say something about its worth when negated ("does not help").
const CI_BEHAVIOUR_WORDS = wordSet('do work works scale scales apply applies count counts counted considered included anything effect value benefit use impact change changes function stack stacks save hurt increased raised grow option');
const CI_DEFICIT_WORDS = wordSet('low lower short small tiny lacking insufficient negative uncapped missing problem behind lagging');
const CI_ACCEPTED_WORDS = wordSet('fine ok okay normal expected irrelevant intended harmless safe acceptable ignorable ci');
const CI_WEAKEST_WORDS = wordSet('weakest lowest worst weakness hole gap shortfall');
const CI_VERDICT_NOUNS = wordSet('pick choice answer solution fix way priority goal target focus aim');
const CI_LINK_WORDS = wordSet(`is are was were be do does did will would shall should can could may might must has have had stays stay remains
  remain becomes become sits sit shows reads displays counts goes falls rises works gives give makes made needs need`);
const CI_CLAUSE_BREAKS = wordSet('but because so since whereas while which then plus yet although though therefore unless if when where');
const CI_COMMA_TOKENS = wordSet(', ( ) :');
const CI_SUBJECTS = wordSet('you we they it i he she');
const CI_INSTRUCTION_LEADS = wordSet(`, : ( ) and or then to you we not never just please should can could must will would may might always also still
  instead so but now first later simply only definitely really actually do`);
const CI_TRANSPARENT_ADVERBS = wordSet('just simply merely blindly even ever actually only always automatically accidentally also really still to');
const CI_ADVICE_SOURCES = wordSet(`advice guide guides anyone people someone everyone tips tip suggestion suggestions claim claims temptation
  urge recommendation recommendations tooltip tooltips players streamers myth idea`);
const CI_MODALS = wordSet('should must could can need needs ought');
const CI_PLACE_VERBS = wordSet('put place socket resocket slot move insert equip transfer swap drop keep use install');
const CI_CASTER_SLOTS = wordSet('wand wands staff staffs staves');
const CI_GENERIC_WEAPON_SLOTS = wordSet('weapon weapons mainhand');
// What may stand between "over" / "than" / "instead of" and the stat that loses the comparison: "over a hybrid ES/life base".
const CI_ITEM_WORDS = wordSet(`with and or that has have having one ones item items gear base bases hybrid hybrids pure piece pieces rare rares
  roll rolls mod mods prefix prefixes suffix suffixes node nodes cluster clusters passive passives other old now equipped another
  es mana armour evasion spirit damage speed fire cold lightning elemental chaos res resist resistance resistances mixed paired combined`);
// Stats a CI character can put into an affix or slot that held life before: "use the life prefix for ES".
const CI_USEFUL_STAT_WORDS = wordSet(`es mana armour evasion spirit damage speed crit critical spell int intelligence str strength dex dexterity
  attribute attributes rarity fire cold lightning elemental level levels charm charms utility`);
const CI_SPACE_WORDS = wordSet('prefix prefixes suffix suffixes affix affixes slot slots roll rolls mod mods modifier modifiers point points');
const CI_REPORT_WORDS = wordSet(`still already currently current now equipped existing old usually often mostly typically sometimes commonly
  generally normally most many guide guides leveling levelling`);
const CI_OTHER_SLOTS = wordSet(`helm helms helmet helmets armour armours armor armors chest chests gloves glove boots boot shield shields buckler
  bucklers foci focus belt belts ring rings amulet amulets flask flasks toolbar toolbars hotbar bar gear sceptre sceptres bow bows
  crossbow crossbows spear spears quarterstaff quarterstaves mace maces axe axes sword swords dagger daggers claw claws flail flails
  quiver quivers circlet circlets robe robes tiara greaves warstaff warstaves talisman talismans offhand`);
const CI_ALL_SLOTS = wordSet('everywhere everything anywhere');
// Joins the slots of a list: "the wand, then the gloves", "first the wand and later the boots".
const CI_RUNE_LIST_WORDS = wordSet(`, ( and or then plus but also next first second third firstly secondly finally lastly last later after afterwards
  afterward before followed along together as if in on`);
const CI_NEXT_SLOTS_RE = (() => {
  const slot = `(?:${[...CI_CASTER_SLOTS, ...CI_GENERIC_WEAPON_SLOTS, ...CI_OTHER_SLOTS, ...CI_ALL_SLOTS].join('|')})\\b`;
  const lead = `(?:(?:,|\\(|and|then|plus|or|but|also|too|now|next|first(?:ly)?|second(?:ly)?|third(?:ly)?|finally|last(?:ly)?|later|before|afterwards?|subsequently|eventually|even|maybe|perhaps|possibly|probably|ideally|preferably|optionally|of course|after(?: (?:that|this|which))?|while|whereas|(?:al)?though|(?:equally|just as) (?:well|good)|followed by|as well(?: as)?|(?:along |together )?with|in addition(?: to)?|over(?= ${slot})|(?:if|once|when|which) [a-z ]{1,40} ,) )*`;
  const rune = '(?:it|them|ones?|another(?: one)?|(?:one|two|some|a few) more|(?:(?:the|an?|any|your|all) )?(?:same|others?|next|second|third|last|rest|remaining|additional|spares?|leftovers?|extras?)(?: ones?| thing| runes?| way)?(?! of\\b)|likewise|(?:\\d+(?: x)?|two|three|four)(?= (?:in|into|on|for|to)\\b))';
  const repeat = `(?:(?:do|repeat|continue|finish|remember|(?:do )?not forget|mov(?:e|ing)(?: on)?|go on|follow(?: (?:it|that|this))? up with|treat|socket|rune|fill|give|so do|so does) )?(?:(?:(?:use|put|place|slot|insert|install|add|get|buy|craft|apply) (?:also )?)?${rune} (?:(?:again|too|also|goes?|belongs?|fits?|applies|works|go) )*)?`;
  const name = `(?:(?:in|into|on|onto|to|for|with|inside|about) )?(?:(?:the|your|each|every|all|both|other|remaining|rest|of|sockets?|slots?|in|on|body) )*(?:(?<=\\b(?:the|your) )(?:(?!(?:in|on|to|for|of|with|and|or|is|are|insteadof|not|runes?|cores?)\\b|${slot})[a-z]+ ){1,3})?${slot}(?: (?:slots?\\b|pieces?\\b|sockets?\\b|else\\b|${slot}))*`;
  const list = `${name}(?:(?: (?:,|and|or|then|plus))+ ${name})*`;
  // "... then your gloves need cold resistance" and "... then the gloves with Iron Runes" are about something else.
  const end = `(?= ?$| (?:,|\\(|\\)|and|then|plus|or|but|too|also|now|next|first|second|third|last|later|before|after\\w*|again|as well|for|to|because|since|so|while|when|if|once|until|with (?:it|them|one|another|the (?:rest|others?|same|remaining))|(?:comes?|are|is) (?:next|second|after)(?= ?$| ,)|(?:should |can |could |must |will |also )*(?:(?:gets?|needs?|wants?|takes?|have|has) )?${rune}(?= ?$| (?:,|and|too|also|as|next)\\b))(?: |$))`;
  // "the same rune in your gloves is even better": it says itself which rune it means, whatever follows.
  const explicit = `(?:(?:use(?: up)?|put|place|slot|insert|install|add) )?(?!(?:it|them)\\b)${rune} (?:(?:again|too|also|should|can|could|will|may|must|go|goes|going|belongs?|belonging|fits?|works?|placed|used|socketed) )*(?=(?:in|into|on|onto|inside|to|for)\\b)`;
  const isOther = '(?! (?:is|are|stays?|should be|must be) (?:an? |the )?(?:[a-z]+ ){1,3}(?:runes?|cores?)\\b)';
  return new RegExp(`^${lead}(?:${explicit}(?=(${name}))\\1${isOther}(?: |$)|${repeat}(?=(${list}))\\2${end})`);
})();
// "for the gloves, an Iron Rune is better": the slot belongs to the rune, item or task named after it. An "Iron Rune in your
// belt" has its own slot and says nothing about the one before.
const CI_OTHER_RUNE_RE = /^, (?!(?:and|or|but|while|whereas|then|plus|so)\b)(?:[a-z\d]+ ){0,5}?(?!(?:same|other|another|spare|extra|leftover|remaining|second|third|next|last|more|the|an?|any|your|these|those|this|that)\b)[a-z]+ (?:runes?|cores?)\b(?! (?:in|into|on|onto|for|to|goes|go)\b)/;
// "for the gloves, look for cold resistance", but not "for the gloves, use one too".
const CI_SAME_RUNE_RE = /^, [a-z]+ (?:also )?(?:it|them|ones?|another|(?:(?:the|an?|any|some|your) )?(?:same|others?|spares?|extras?|leftovers?|second))\b/;
const opensOtherTopic = (rest) => CI_OTHER_RUNE_RE.test(rest) ||
  (rest.startsWith(', ') && CI_VERBS.get(rest.split(' ')[1])?.form === 'bare' && !CI_SAME_RUNE_RE.test(rest));

const CI_PHRASES = [
  [/[\u2018\u2019\u02bc\u00b4`]/g, "'"],
  [/\bn\/a\b/g, 'irrelevant'],
  [/[\u201c\u201d*_#~]/g, ' '],
  [/\b(?:e\.g|i\.e)\.?/g, ' '],
  [/\b(max|min|approx|incl|vs|etc)\./g, '$1 '],
  [/[\u2192\u21d2]|(?:--?|==?)>/g, ' switchto '],
  [/\bcan't\b|\bcant\b|\bcannot\b/g, 'can not'],
  [/\bwon't\b|\bwont\b/g, 'will not'],
  [/\bain't\b/g, 'is not'],
  [/n't\b/g, ' not'],
  [/\b(do|does|did|is|are|was|should|would|could|have|has)nt\b/g, '$1 not'],
  [/\b(you|we|they|i)'(?:re|m)\b/g, '$1 are'],
  [/\b(you|we|they|i|it|that)'ll\b/g, '$1 will'],
  [/\b(you|we|they|i)'ve\b/g, '$1 have'],
  [/\b(you|we|they|i|it)'d\b/g, '$1 would'],
  [/\b(it|that|there|what|here|life|resistance)'s\b/g, '$1 is'],
  [/\blet's\b/g, 'let us'],
  [/\bre-(?=[a-z])/g, 're'],
  [/\b(un|de)-(?=[a-z])/g, '$1'],
  [/\s[-\u2013\u2014]+\s|[\u2013\u2014]/g, ' , '],
  [/([a-z\d])-(?=[a-z])/g, '$1 '],
  [/\bdrain(s|ing)? (?=(?:your |all |away )*life\b)/g, 'remove$1 '],
  [/\benergy shields?\b/g, 'es'],
  [/\bchaos inoculation\b/g, 'ci'],
  [/\bskeletal (?:warriors?|snipers?|reavers?|arsonists?|clerics?|brutes?|(?:storm|frost) mages?)\b/g, 'skeletons'],
  // Passives that are named after life but do not raise the player's own.
  [/\b(?:eternal life(?! flask)|choice of life|relinquish your life)\b|^\W*offering life\W*$|\boffering life(?= (?:nodes?|passives?|clusters?|notables?)\b)/g, 'othernotable'],
  [/(?<!\bperfect )\b(?:(?:lesser|greater) )?essences? of ruin\b/g, 'chaosessence'],
  [/\b(?:(?:lesser|greater|perfect) )?essences? of the body\b/g, 'lifeessence'],
  [/\btrade (?=(?:search|filter|site|website|quer|link|listing|tab|page|window|league|price|value|stat)[a-z]*\b)/g, 'market '],
  [/\bblock (?=(?:(?:the|any|your|an?|every) )?(?:life|hp|chaos)\b)/g, 'avoid '],
  [/\b(?:(?:would|will|does|do|could|can) not|never) hurts?\b(?! (?:you|your|me|us|them|it)\b)/g, 'helps'],
  [/\bno such thing as (?:too much|too many)\b/g, 'need more'],
  [/\b(?:soul cores? of jiquani|jiquani(?:'s)? (?:soul )?cores?|cores? of jiquani|soul cores?: jiquani)\b/g, 'jiquanicore'],
  [/\b(?:(?:lesser|greater|iron|perfect) )?body runes?\b/g, 'bodyrune'],
  [/\bt(\d{1,2})\b/g, 'tier $1'],
  [/\bin exchange for\b|\bat the (?:cost|expense) of\b/g, 'losing'],
  [/\bthink twice before\b|\bhold off (?:on|from)\b/g, 'avoid'],
  [/\bdrop(?:s|ped|ping)? (?=below|under)/g, 'fall '],
  [/ > /g, ' over '],
  [/\bhold(?:s|ing)? (?:you|your build) back\b/g, 'worse'],
  [/\bbetter (?:used|spent|invested|placed) (?:on|in|elsewhere)\b/g, 'wasted'],
  [/\b(?:quality of life|life happens)\b/g, 'convenience'],
  [/\boption [a-d]\b/g, 'option'],
  [/\b(?:have|has|is|are) (?:(?:still|some|enough|more|plenty of) )?(?:room|space) for\b/g, 'want'],
  [/\bhit points?\b/g, 'hitpoints'],
  [/\b(?:main|off) hand (?=(?:wand|staff)\b)/g, ''],
  [/\bbody armou?r(?=s?\b)/g, 'chest'],
  [/\b(main|off) hand\b/g, '$1hand'],
  [/\b(?:full|low|half) (?:health|hp)\b/g, 'low life'],
  [/\b(?:effective|total effective) (?:health|hp|hitpoints)(?: pool)?\b/g, 'toughness'],
  [/(?:, ?)?\b(?:under any circumstances|for any reason|on any account|at all costs|by any means|whatever you do|no matter what)\b,?/g, ' '],
  [/\bnot be (?:afraid|shy|scared|worried|ashamed)\b/g, 'do'],
  [/\b(?:go|goes|going) a long way\b/g, 'help'],
  [/\b(?:takes?|taking|took|eats?|eating) (?:up|(?:a|one|the) (?:slot|prefix|suffix|affix))\b/g, 'waste'],
  [/\btak(e|ing) back\b/g, (_m, e) => (e === 'e' ? 'refund' : 'refunding')],
  [/\b(?:get|gets|getting|got) back from\b/g, 'refund from'],
  [/\block(ing)? in\b/g, 'keep$1'],
  [/\bsort(ing)? out\b/g, 'fix$1'],
  [/\bfilter(ing)? for\b/g, 'look$1 for'],
  [/\bfilter(ing)? out\b/g, (_m, ing) => (ing ? 'removing' : 'remove')],
  [/\bwould (?:like|love|prefer) to (?:see|have|get)\b/g, 'want'],
  [/\bcosts? (?:(?:you|us) )?nothing to\b/g, 'easy to'],
  [/\b(?:drops?|falls?) (?:out of|off) (?:your|the) (?=(?:[a-z]+ ){0,3}(?:list|plan|search)\b)/g, 'are useless on the '],
  [/\bbelongs? (?=(?:in|at|on|with) the (?:vendor|stash|bin|trash|shop)\b)/g, 'is useless '],
  [/\bplays? (?:no|little|hardly any) (?:role|part)\b/g, 'does nothing'],
  [/\bplays? an? (?:[a-z]+ )?(?:role|part)\b/g, 'is important'],
  [/\bweak (?:point|spot|link|slot)\b/g, 'weakness'],
  [/\bstop (?:[a-z]+ ){0,2}(?:once|when|as soon as) you (?:have|hit|get|see|roll|find)\b/g, 'look for'],
  [/\bvendors\b/g, 'merchants'],
  [/\bone shots?\b|\bone shot(?:ted|ting)\b/g, 'oneshot'],
  [/\bcheck (?=(?:[a-z]+ ){1,4}for (?:[a-z]+ ){0,4}(?:with|that have) )/g, 'look '],
  [/\b(?:held back|weighed down|spoiled|spoilt|ruined|let down|limited) by\b/g, 'worse with'],
  [/\b(?:walk|scroll|look|go) past (?=(?:it|them|those|these|any|the)\b)/g, 'skip '],
  [/\bget(ting)? rid of\b/g, (_m, ing) => (ing ? 'removing' : 'remove')],
  [/\bgiv(e|es|ing) up(?: on)?\b/g, (_m, e) => ({ e: 'drop', es: 'drops', ing: 'dropping' }[e])],
  [/\bcom(?:e|es|ing) with\b/g, 'has'],
  [/\b(?:takes?|taken|taking) care of\b/g, 'handled'],
  [/\bcount (?=(?:a|an|the|your|any|each|every|all|this|that)\b)/g, 'treat '],
  [/\beven though\b|\bdespite the fact that\b/g, 'although'],
  [/\b(?:go|do)(ing)? without\b/g, (_m, ing) => (ing ? 'skipping' : 'skip')],
  [/\bcut(ting)? (?:back|down) on\b/g, (_m, ing) => (ing ? 'cutting' : 'cut')],
  [/\bhold(ing)? on ?to\b/g, (_m, ing) => (ing ? 'keeping' : 'keep')],
  [/\b(?:load|stock)(ing)? up on\b/g, (_m, ing) => (ing ? 'stacking' : 'stack')],
  [/\b(?:watch out for|beware of|steer clear of|(?:stay|steer|keep|shy) away from|(?:advise|recommend|decide) against)\b/g, 'avoid'],
  [/\b(?:less|fewer|lower) than\b/g, 'less'],
  [/\bmake (?:sure|certain)\b|\bbe sure\b/g, 'ensure'],
  [/\b(?:instead|in place) of\b|\brather than\b/g, 'insteadof'],
  [/\bin favou?r of\b/g, 'infavorof'],
  [/\bout of\b|\baway from\b/g, 'outof'],
  [/\b(?:no|not any) longer\b/g, 'nolonger'],
  [/\bnot (?:just|only|merely|simply)\b/g, 'notjust'],
  [/\bbad (?:idea|move|call|choice)\b/g, 'mistake'],
  [/\blow priority\b/g, 'skippable'],
  [/\b(?:why not|why do not (?:you|we)|how about|what about|have you (?:considered|tried|thought about))\b/g, 'consider'],
  [/\bnothing (?:beats|matches|is better than|compares to)\b/g, 'best is'],
  [/\bno (?:better|greater|stronger|substitute|replacement|alternative)\b[^.,;!?]{0,30}? (?:than|for|to)\b/g, 'best is'],
  [/\b(?:not|never) go wrong (?:with|by)?\b/g, 'choose'],
  [/\b(?:not|never) (?:have |get |stack )?(?:too much|too many)\b/g, 'need more'],
  [/\bnot have (?:so|this|such) (?:little|low)\b/g, 'need more'],
  [/\bnever (?:[a-z]+ )?enough\b/g, 'need more'],
  [/\btoo (?:little|few)\b|\binsufficient\b/g, 'lack'],
  [/\bnot (?:[a-z]+ ){0,3}enough\b|\bwithout enough\b/g, 'lack'],
  [/\b(?:short|low) on\b/g, 'lack'],
  [/\btoo (?:much|many)\b/g, 'toomuch'],
  [/\bneed for\b/g, 'demandof'],
  [/\s*&\s*|\s\+\s/g, ' and '],
  [/([a-z])\s*\/\s*(?=[a-z])/g, '$1 and '],
];
const CI_QUESTION_OPENERS = wordSet('should could would can may might do does did is are was were will has have what which who where when why how whether');
const CI_YES_WORDS = wordSet('yes absolutely definitely certainly yep yeah');
const CI_NO_WORDS = wordSet('no not never nope skip nolonger');

function ciTokenize(text) {
  let str = String(text || '').toLowerCase();
  for (const [re, to] of CI_PHRASES) str = str.replace(re, to).replace(/ {2,}/g, ' ');
  return str.match(/\d+(?:[.,]\d+)*|[a-z]+|'s\b|[%+.,;:!?()|\u2022\u00b7=-]/g) || [];
}

function splitCiSentences(tokens) {
  const sentences = [];
  let current = [];
  const flush = (question = false) => {
    if (current.length) sentences.push({ tokens: current, question });
    current = [];
  };
  for (const tok of tokens) {
    if (tok === '?') flush(true);
    // The length cap keeps the per-mention scans fast on a wall of text without punctuation.
    else if (current.length >= 150 || tok === '.' || tok === '!' || tok === ';' || tok === '|' || tok === '\u2022' || tok === '\u00b7') flush();
    else current.push(tok);
  }
  flush();
  return sentences;
}

const isCiNumber = (tok) => /^\d/.test(tok || '');
const isCiBreak = (tok) => CI_CLAUSE_BREAKS.has(tok);

const isCiEnemyWord = (t, i) => CI_ENEMY_WORDS.has(t[i]) && !(t[i] === 'target' && !CI_DETERMINERS.has(t[i - 1]) && t[i + 1] !== "'s");

// "Rare monsters in this area have", "your minions need": is the verb at `v` about somebody else than the player?
function hasOtherSubject(t, v) {
  let from = v;
  while (from > 0 && !CI_COMMA_TOKENS.has(t[from - 1]) && !isCiBreak(t[from - 1])) from -= 1;
  if (t.slice(from, v).some((tok) => /^(?:you|yourself|we|i|character|build)$/.test(tok))) return false;
  let head = v - 1;
  while (head > from && (CI_TRANSPARENT_ADVERBS.has(t[head]) || /^(?:all|both|usually|often|that|which|who)$/.test(t[head]))) head -= 1;
  let before = head - 1;
  while (before >= from && (CI_DETERMINERS.has(t[before]) || CI_OWNER_ADJECTIVES.has(t[before]))) before -= 1;
  const isOther = (i) => CI_MINION_WORDS.has(t[i]) || (isCiEnemyWord(t, i) && !CI_MINION_VERBS.has(t[v]));
  if (/^(?:it|they)$/.test(t[head])) {
    // "Finish the boss before it regains life"
    let named = head - 1;
    while (named >= 0 && !isOther(named) && !CI_OTHER_SLOTS.has(t[named]) && !CI_ITEM_WORDS.has(t[named])) named -= 1;
    return named >= 0 && isOther(named);
  }
  if (isOther(head) && !/^(?:against|versus|vs|for|with|from|by|of|to|on)$/.test(t[before] || '')) return true;
  while (from < v && (CI_DETERMINERS.has(t[from]) || CI_OWNER_ADJECTIVES.has(t[from]) || t[from] === 'of')) from += 1;
  return isOther(from);
}

// "Your minions need life", "the boss has 25% chaos resistance" and "gives monsters more life" name the stats of others.
function isOwnedByOthers(t, start, end) {
  const scaled = t.slice(start, end).some((tok) => tok === 'more' || tok === 'extra' || tok === 'increased');
  const hasOwnerBefore = (to) => t.slice(0, to).some((word, j) => CI_MINION_WORDS.has(word) || isCiEnemyWord(t, j));
  if ((t.slice(start, end).includes('their') || t[end] === 'they') && hasOwnerBefore(start)) return true;
  let linked = false;
  let listed = false;
  for (let i = start - 1; i >= Math.max(0, start - 14); i -= 1) {
    const tok = t[i];
    if (CI_MINION_WORDS.has(tok) || isCiEnemyWord(t, i) || (tok === 'rares' && scaled)) {
      let before = i - 1;
      while (before >= 0 && (CI_DETERMINERS.has(t[before]) || CI_OWNER_ADJECTIVES.has(t[before]))) before -= 1;
      if (/^(?:give|grant|provide|offer|lend)$/.test(CI_VERBS.get(t[before])?.base || t[before])) return !listed;
      if (/^(?:against|versus|vs|beat|kill|fight|fighting|facing|survive|for)$/.test(t[before] || '')) return false;
      return !listed && (linked || !scaled);
    }
    if (tok === 'their' && hasOwnerBefore(i)) return true;
    if (CI_OWNER_VERBS.has(tok) || CI_MINION_VERBS.has(tok)) {
      if (listed && CI_LINK_WORDS.has(t[end])) return false;
      return hasOtherSubject(t, i);
    }
    if (tok === ',') { listed = true; continue; }
    if (tok === 'from' && CI_VERBS.get(t[i + 1])?.form === 'ing') continue;
    if (CI_VERBS.get(tok)?.form === 'ing' && t[i - 1] === 'from') { linked = true; continue; } // "stops enemies from regenerating life"
    if (!CI_OWNER_LINK_WORDS.has(tok) && !isCiNumber(tok)) break;
    if (!/^(?:to|and|the|of|%|\+|on|from)$/.test(tok) && !isCiNumber(tok)) linked = true;
  }
  let i = end;
  while (i < end + 6 && (/^(?:and|or|all|elemental|chaos)$/.test(t[i]) || CI_LIFE_WORDS.has(t[i]) || CI_RES_WORDS.has(t[i]))) i += 1;
  const link = t[i];
  if (link !== 'of' && link !== 'for' && link !== 'to' && link !== 'on') return false;
  i += 1;
  while (CI_DETERMINERS.has(t[i]) || t[i] === 'all') i += 1;
  const isGiven = link === 'to' && /^(?:give|grant|provide)$/.test(CI_VERBS.get(t[start - 1])?.base);
  return CI_MINION_WORDS.has(t[i]) || ((link === 'of' || isGiven || t[start - 1] === '-') && CI_ENEMY_WORDS.has(t[i]));
}

// "at 35% life", "below half life", "on low life" name a state of the character, not a stat to invest in.
function isLifeStateCondition(t, start, core) {
  const prev = t[core - 1];
  if (prev === 'low' || prev === 'full' || prev === 'half') return !/^(?:totals?|pools?)$/.test(t[core + 1] || '');
  let i = core - 1;
  while (i >= start && /^(?:max|maximum|your|total|of|the|own)$/.test(t[i])) i -= 1;
  if ((prev === 'max' || prev === 'maximum') && /^(?:at|on)$/.test(t[core - 2] || '')) return true;
  if (t[i] !== '%' || !isCiNumber(t[i - 1])) return false;
  const lead = t[i - 2] || '';
  return /^(?:at|below|under|above|beneath|over|reach|reaches|hit|hits|until|than|between|from|around|near)$/.test(lead) ||
    (lead === 'to' && t[i - 3] !== 'up');
}

function findCiMentions(t) {
  const mentions = [];
  for (let i = 0; i < t.length; i += 1) {
    if (/^(?:bodyrune|jiquanicore|lifeessence|chaosessence)$/.test(t[i])) {
      mentions.push({ kind: t[i], named: true, strong: true, start: i, end: i + 1 });
      continue;
    }
    let kind = '';
    let core = i;
    let end = i + 1;
    if (CI_LIFE_WORDS.has(t[i])) {
      kind = 'life';
    } else if (t[i] === 'chaos') {
      let j = i + 1;
      while (j < i + 9 && CI_ELEMENT_WORDS.has(t[j])) j += 1;
      if (CI_RES_WORDS.has(t[j])) {
        kind = 'chaosres';
        end = j + 1;
      } else if (CI_RES_WORDS.has(t[i - 2]) && /^(?:to|including|especially|incl)$/.test(t[i - 1])) {
        kind = 'chaosres';
        core = i - 2;
      } else if (/^(?:is|at|sits)$/.test(t[i + 1] || '') && t.slice(i + 2, i + 6).includes('%') && t.some((tok) => CI_RES_WORDS.has(tok))) {
        kind = 'chaosres'; // "Your fourth resistance is behind: chaos is only 12%"
      }
    }
    if (!kind) continue;
    let start = core;
    const isAmount = (j) => CI_AMOUNT_WORDS.has(t[j]) && (t[j] !== 'as' || /^(?:much|many)$/.test(t[j + 1]));
    while (start > 0 && (isAmount(start - 1) || isCiNumber(t[start - 1]) ||
      (t[start - 1] === 'to' && (t[start - 2] === '%' || isCiNumber(t[start - 2]))) ||
      (kind === 'chaosres' && /^(?:fire|cold|lightning|and|elemental)$/.test(t[start - 1])))) start -= 1;
    if (kind === 'chaosres') {
      if (!CI_RES_REDUCTION_WORDS.has(t[end]) && !isOwnedByOthers(t, start, end)) {
        mentions.push({ kind, named: false, strong: true, slotNoun: /^slots?$/.test(t[end] || ''), start, end });
      }
      i = Math.max(i, end - 1);
      continue;
    }
    const next = t[end] || '';
    if (CI_NOT_PLAYER_LIFE_NOUNS.has(next)) continue;
    if (/^(?:easier|harder|simpler|miserable)$/.test(next) || /^(?:real|shelf)$/.test(t[i - 1] || '')) continue;
    if (/^(?:save|saves|saved|saving)$/.test(t[start - 1] || '') && t[start] === 'your' && start === i - 1 && !CI_LIFE_NOUNS.has(next)) continue;
    if (next === 'as' && /^(?:extra|chaos)$/.test(t[end + 1] || '')) continue;
    if (t[i] !== 'life' && next === 'pool' && t.includes('es')) continue;
    const isLifeItem = CI_OTHER_SLOTS.has(next) || CI_CASTER_SLOTS.has(next);
    const isFlask = /^flasks?$/.test(next) || (/^(?:and|or)$/.test(next) && t[end + 1] === 'mana' && /^flasks?$/.test(t[end + 2] || ''));
    while (CI_LIFE_NOUNS.has(t[end]) && end < i + 6) end += 1;
    if (isOwnedByOthers(t, start, end)) continue;
    const state = isLifeStateCondition(t, start, i);
    const single = end === i + 1 && (t[end] === '1' ? !/^(?:%|to)$/.test(t[end + 1] || '')
      : (/^(?:1|one)$/.test(t[i - 1] || '') || (/^max(?:imum)?$/.test(t[i - 1] || '') && /^(?:1|one)$/.test(t[i - 2] || ''))) &&
        !/^(?:[+.-]|tier)$/.test(t[/^max/.test(t[i - 1]) ? i - 3 : i - 2] || ''));
    mentions.push({
      kind: isFlask ? 'flask' : 'life',
      named: isFlask,
      strong: isFlask || isLifeItem || end > i + 1 || t.slice(start, i).some((tok) => /^(?:max|maximum|\+)$/.test(tok) || isCiNumber(tok)),
      described: state || single,
      item: isLifeItem || (/^(?:and|or)$/.test(next) && t[end + 1] === 'es' && CI_OTHER_SLOTS.has(t[end + 2])) || /^(?:gear|items?|bases?|hybrids?|pieces?|ones?|jewell?ery)$/.test(next),
      slotNoun: /^slots?$/.test(t[end] || ''),
      archetype: /^(?:build|builds|based|character|characters|variant|version)$/.test(t[end] || ''),
      start,
      end,
    });
  }
  return mentions;
}

// Walks left from a verb and counts everything that reverses it: "do not ...", "avoid ...ing", "it is a mistake to ...".
function countCiInversions(t, verbIdx, form) {
  let inversions = 0;
  let crossedAnd = false;
  for (let i = verbIdx - 1; i >= Math.max(0, verbIdx - 40); i -= 1) {
    const tok = t[i];
    const verb = CI_VERBS.get(tok);
    const next = t[i + 1];
    if (CI_COMMA_TOKENS.has(tok)) {
      // "do not buy, craft, or roll": keep reading left only across a bare list of verbs.
      let j = i - 1;
      while (j >= 0 && (CI_TRANSPARENT_ADVERBS.has(t[j]) || t[j] === 'or' || t[j] === 'and')) j -= 1;
      if (tok === ',' && j >= 0 && (/^(?:not|never)$/.test(t[j]) || (CI_VERBS.has(t[j]) && (CI_NEGATORS.has(t[j - 1]) || t[j - 1] === ',' || CI_TRANSPARENT_ADVERBS.has(t[j - 1]) || t[j - 1] === 'or')))) continue;
      break;
    }
    if (isCiBreak(tok) || tok === 'instead' || tok === 'switchto') break;
    if (tok === 'and') { crossedAnd = true; continue; }
    if (CI_SUBJECTS.has(tok)) {
      if (i === 0 || crossedAnd || CI_COMMA_TOKENS.has(t[i - 1]) || t[i - 1] === 'and' || t[i - 1] === 'or' || isCiBreak(t[i - 1])) break;
      continue;
    }
    if (tok === 'notjust') {
      if (CI_VERBS.get(t[verbIdx])?.cls === 'divest') inversions += 1;
      if (crossedAnd) break;
      continue;
    }
    if (tok === 'than' && i === verbIdx - 1) { // "better than keeping the Life Flask"
      inversions += 1;
      break;
    }
    if (CI_NEGATORS.has(tok)) {
      if (tok === 'nor' || (tok === 'no' && /^(?:doubt|matter|wonder)$/.test(next || ''))) continue;
      inversions += 1;
      if (crossedAnd) break;
      continue;
    }
    if (crossedAnd && form !== 'ing') continue;
    let after = i + 1;
    while (after < verbIdx && (CI_TRANSPARENT_ADVERBS.has(t[after]) || /^(?:about|the|urge|temptation|into|on|from|by|for|of|with|not)$/.test(t[after]))) after += 1;
    const leadsIntoVerb = after === verbIdx || CI_VERBS.get(t[after])?.form === 'ing' || CI_VERBS.get(t[after])?.cls === 'aspect';
    if (verb?.base === 'lose' && t[verbIdx - 1] === 'by') {
      inversions += 1; // "you lose nothing by skipping life"
    } else if (verb && (verb.cls === 'aspect' || (verb.cls === 'divest' && verb.base !== 'free'))) {
      const citesAdvice = verb.base !== 'lose' && t.slice(i + 1, Math.min(verbIdx, i + 6)).some((word) => CI_ADVICE_SOURCES.has(word));
      if (citesAdvice || (leadsIntoVerb && (verb.base !== 'resist' || /^(?:the|any|every|all|that|this)$/.test(next || '')) && (form === 'ing' || next === 'to' || next === 'the' || verb.cls === 'aspect'))) inversions += 1;
    } else if (CI_BAD_IDEA_WORDS.has(tok) || /^(?:harm|shame|downside)$/.test(tok)) {
      if (leadsIntoVerb || /^(?:to|in|if)$/.test(next || '')) inversions += 1;
    }
  }
  return inversions;
}

// "Rings with life look bad there"
const isCiLooksWord = (t, i) => /^(?:looks?|seems?|sounds?)$/.test(t[i] || '') && (CI_WORTHLESS_WORDS.has(t[i + 1]) || CI_WORTHWHILE_WORDS.has(t[i + 1]));

// Reads what a sentence says ABOUT the mention: "... is useless" (-1), "... should be stacked" (+1), otherwise 0.
function scoreCiPredicate(t, from) {
  let negated = false;
  let pending = 0;
  let modal = false;
  let worth = 0;
  for (let i = from; i < Math.min(t.length, from + 24); i += 1) {
    const tok = t[i];
    if (i > from && (isCiBreak(tok) || tok === 'as' || tok === 'and')) break;
    if (CI_COMMA_TOKENS.has(tok) && tok !== ':' && i > from) break;
    const sign = (value) => (negated ? -value : value);
    if (tok === 'nothing') return -1;
    if (tok === 'notjust') continue;
    if (CI_NEGATORS.has(tok)) { negated = !negated; continue; }
    if (tok === 'capped') return modal ? sign(1) : -1;
    if (tok === 'could' && t[i + 1] === 'be' && /^an?$/.test(t[i + 2] || '') && !t.slice(i + 3, i + 8).some((word) => word === 'upgrade' || CI_WORTHWHILE_WORDS.has(word))) return sign(-1);
    if (/^(?:should|must|be|ought)$/.test(tok)) {
      modal = true;
      if (tok !== 'be' && !negated) pending = 1;
      continue;
    }
    if (/^(?:be|become)$/.test(tok) && CI_USEFUL_STAT_WORDS.has(t[i + 1])) return sign(-1); // "should become Energy Shield"
    if (/^(?:higher|bigger|larger|raised|improved)$/.test(tok) && t.slice(from, i).some((word) => CI_MODALS.has(word))) return sign(1);
    if (/^counts?$/.test(tok) && !negated && !/^(?:as|for|toward|towards|against|the|on)$/.test(t[i + 1] || '')) worth = 1;
    if (tok === 'lower' && CI_DETERMINERS.has(t[i + 1])) continue; // "life mods lower the price"
    if (CI_DEFICIT_WORDS.has(tok) || (tok === '-' && isCiNumber(t[i + 1])) || (tok === 'at' && /^(?:0|zero)$/.test(t[i + 1] || ''))) {
      if (t.slice(from, i).some((word) => word === 'can' || word === 'may')) return negated ? 1 : -1; // "can stay negative"
      if (/^(?:ehp|dps|damage|value|benefit|gain)$/.test(t[i + 3] || '')) return -1; // "rated at 0% EHP"
      return !negated && !t.slice(i).some((word) => CI_ACCEPTED_WORDS.has(word)) ? 1 : 0;
    }
    if (CI_WORTHLESS_WORDS.has(tok)) return sign(-1);
    // "Your chaos resistance is the hole in your defences", but not "the life belt is your weakest piece"
    if (CI_WEAKEST_WORDS.has(tok) && !negated && !/^(?:slot|piece|item|link|spot)s?$/.test(t[i + 1] || '')) return t.slice(i).some((word) => CI_ACCEPTED_WORDS.has(word)) ? 0 : 1;
    if (/^(?:1|one)$/.test(tok) && t[i + 1] !== '%' && /^(?:is|are|was|be|at|to|as|only|just|reads|stays|remains|becomes|exactly|:)$/.test(t[i - 1] || ':')) return -1;
    if (CI_WORTHWHILE_WORDS.has(tok)) {
      if (negated) return -1;
      if (tok === 'worth') return /^(?:nothing|less|little|0|zero)$/.test(t[i + 1] || '') ? -1 : 1;
      worth = 1;
      continue;
    }
    let verb = isCiLooksWord(t, i) ? null : CI_VERBS.get(tok);
    if ((CI_VERDICT_NOUNS.has(tok) && CI_DETERMINERS.has(t[i - 1])) || (tok === 'free' && /^(?:is|are)$/.test(t[i - 1] || '') && t[i + 1] !== 'to')) { // "is the answer", "is free"
      if (negated) return -1;
      worth = 1;
      continue;
    }
    if (verb && verb.form === 'bare' && CI_DETERMINERS.has(t[i - 1])) verb = null;
    if (verb?.base === 'get' && CI_VERBS.get(t[i + 1])?.form === 'ed') verb = null; // "gets replaced"
    if (verb?.cls === 'beat') return sign(t[i + 1] === 'by' ? -1 : 1);
    if (negated && (verb?.cls === 'divest' || verb?.cls === 'swap')) return verb.form === 'bare' ? 0 : 1; // "cannot change" / "should not be replaced"
    if (negated && (CI_BEHAVIOUR_WORDS.has(tok) || verb)) return -1;
    if (tok === 'go' || tok === 'goes') {
      if (/^(?:in|into|on|onto|inside)$/.test(t[i + 1] || '') && readCiSlots(t.slice(i + 2, i + 5)).length) return sign(1); // "goes in your gloves"
      if (modal || pending || /^(?:can|to)$/.test(t[i - 1] || '')) return -1;
      continue;
    }
    if (!verb) continue;
    if (verb.cls === 'divest') return -1;
    if (verb.cls === 'swap') return /^(?:for|to|into|with)$/.test(t[i - 1] || '') ? 1 : -1;
    if (verb.cls === 'waste') return -1;
    if (verb.base === 'need' || verb.base === 'require') {
      if (verb.form === 'ed') return 1;
      pending = 1;
      modal = true;
      continue;
    }
    if (/^(?:give|provide|offer|grant|add|gain)$/.test(verb.base) && verb.form !== 'ed') {
      if (/^(?:0|zero|no|less|little|nothing)$/.test(t[i + 1] || '')) return -1;
      worth = 1;
      continue;
    }
    if (verb.cls === 'invest' && (verb.form !== 'ed' || modal)) return 1;
  }
  return pending || worth;
}

function ciSwapSign(t, verbIdx, mention) {
  for (let i = mention.start - 1; i > verbIdx; i -= 1) {
    if (/^(?:from|outof|off)$/.test(t[i])) return -1;
    if (/^(?:to|into|onto|for|with|by|toward|towards|infavorof|switchto)$/.test(t[i])) {
      // In "swap rings with life for ES rings" the first "with" only describes the ring being replaced.
      return t[i] === 'with' && t.slice(mention.end, mention.end + 6).some((tok) => tok === 'for' || tok === 'with') ? -1 : 1;
    }
  }
  return -1;
}

// "Move the Body Rune into your Helmet" / "Drop your Life Flask onto the toolbar" place the item rather than remove it.
function isCiPlacement(t, verb, from) {
  if (/^(?:change|convert|turn|exchange|reroll|transition|switch|replace|trade)$/.test(verb.base)) return false;
  for (let i = from; i < Math.min(t.length, from + 8); i += 1) {
    if (CI_COMMA_TOKENS.has(t[i]) || isCiBreak(t[i])) return false;
    if (t[i] === 'from') {
      i += 1;
      while (CI_DETERMINERS.has(t[i])) i += 1;
      continue;
    }
    if (/^(?:into|onto|to)$/.test(t[i]) || (verb.base === 'drop' && /^(?:in|on)$/.test(t[i]))) {
      return t.slice(i + 1, i + 5).some((tok) => CI_CASTER_SLOTS.has(tok) || CI_GENERIC_WEAPON_SLOTS.has(tok) || CI_OTHER_SLOTS.has(tok) || tok === 'slot');
    }
    if (/^(?:for|with|in|on)$/.test(t[i])) return false;
  }
  return false;
}

function findCiGoverningVerb(t, mention) {
  for (let i = mention.start - 1; i >= Math.max(0, mention.start - 40); i -= 1) {
    const tok = t[i];
    if (isCiBreak(tok)) return null;
    if (tok === 'switchto') return { idx: i, base: 'switch', cls: 'invest', form: 'bare' };
    if (/^(?:is|are|was|were|be|become)$/.test(tok)) return { idx: i, base: 'be', cls: 'copula', form: 's' };
    if (/^(?:has|have|had|having)$/.test(tok)) return { idx: i, base: 'have', cls: 'have', form: tok === 'have' ? 'bare' : 's' };
    const verb = CI_VERBS.get(tok);
    if (!verb) continue;
    const prev = t[i - 1] || '';
    if (t[i + 1] === 'such' && t[i + 2] === 'as') continue; // "rolls such as life"
    if (verb.form === 'bare' && i > 0 && t[i + 1] === ':' && !/^(?:to|not|never|and|or|you|please|always|only|can|could|should|will)$/.test(prev)) continue; // "Shopping list: ..."
    if (verb.form === 'ing' && t[i + 2] === ':') continue; // "Crafting tip: ..."
    // "your focus", "the roll", "with added life": the word is a noun or adjective here, not the governing verb.
    const relative = prev === 'that' && t[i - 2] && !CI_VERBS.has(t[i - 2]) && !/^(?:in|on|for|with|to|from|of|and|or|,)$/.test(t[i - 2]);
    if ((verb.form === 'bare' || verb.form === 's') && !relative && ((CI_DETERMINERS.has(prev) && !(verb.form === 's' && /^(?:this|that)$/.test(prev))) || CI_LIFE_WORDS.has(prev))) continue;
    if (verb.form === 'ed' && (/^(?:with|for|and|the|some)$/.test(prev) || (tok === 'left' && CI_DETERMINERS.has(prev)))) continue;
    // "To beat bosses life regen helps": the object of "beat" is the enemy.
    if (verb.cls === 'beat' && t.slice(i + 1, mention.start).some((_word, j) => isCiEnemyWord(t, i + 1 + j)) && !/^(?:with|by|through|using)$/.test(t[mention.start - 1])) continue;
    const leavesOut = verb.base === 'leave' && /^(?:off|out|outof|behind)$/.test(t[i + 1] === 'out' ? 'out' : t[mention.end] || '');
    return { idx: i, ...verb, ...(leavesOut ? { cls: 'divest' } : {}) };
  }
  return null;
}

// The "that", "which" or "whose" that ties the verb at `v` to an item named before it, or -1.
function findCiRelativePronoun(t, v) {
  let i = v - 1;
  while (i > 0 && (CI_TRANSPARENT_ADVERBS.has(t[i]) || /^(?:can|could|will|would|do|does|not|already|currently)$/.test(t[i]))) i -= 1;
  if (/^(?:that|which)$/.test(t[i] || '')) return i;
  const whose = t.lastIndexOf('whose', v);
  return whose > 0 && v - whose <= 4 ? whose : -1;
}

const isCiItemWord = (tok) => CI_ITEM_WORDS.has(tok) || CI_DETERMINERS.has(tok) || CI_AMOUNT_WORDS.has(tok) || CI_LIFE_WORDS.has(tok) ||
  CI_OTHER_SLOTS.has(tok) || CI_CASTER_SLOTS.has(tok) || isCiNumber(tok);

/** Is the stat on the losing side: "... over a hybrid ES/life base", "... than a ring with life", "prefer ES to life"? */
function losesCiComparison(t, from, mention, verb = null) {
  for (let i = mention.start - 1; i > from; i -= 1) {
    if (t[i] === 'than' || t[i] === 'insteadof' || t[i] === 'before' || (t[i] === 'over' && !isCiNumber(t[i + 1]))) return true;
    if (t[i] === 'to' && (verb?.base === 'prefer' || /^(?:superior|preferable)$/.test(t[i - 1]))) return true;
    if (!isCiItemWord(t[i])) return false;
  }
  return false;
}

// "Everything except life", "anything but chaos resistance".
function isCiException(t, mention) {
  let i = mention.start - 1;
  while (i > 0 && isCiItemWord(t[i])) i -= 1;
  return /^(?:except|excluding|minus)$/.test(t[i] || '') || (t[i] === 'but' && t.slice(Math.max(0, i - 2), i).some((tok) => /^(?:anything|everything|whatever|all|any|every)$/.test(tok)));
}

// The words behind "to", "for" or "with" up to the end of the clause: what takes the place of the stat.
function readCiTarget(t, from) {
  let to = from;
  while (to < Math.min(t.length, from + 9) && !CI_COMMA_TOKENS.has(t[to]) && !isCiBreak(t[to])) to += 1;
  const words = t.slice(from, to);
  return { asksForLife: words.some((tok) => CI_LIFE_WORDS.has(tok)), isUseful: words.some((tok) => CI_USEFUL_STAT_WORDS.has(tok)) };
}

// "Use the life prefix for Energy Shield" is about the place on the item, not about life.
function isCiSpaceReuse(t, mention, verb) {
  let after = mention.end;
  while (CI_SPACE_WORDS.has(t[after])) after += 1;
  const isSpace = t.slice(mention.start, after).some((tok) => CI_SPACE_WORDS.has(tok)) || / slots? of /.test(` ${t.slice(Math.max(0, mention.start - 2), mention.end).join(' ')} `);
  const link = t[after];
  if (!isSpace || !(link === 'for' || (link === 'to' && verb?.base === 'give') || (link === 'with' && verb?.base === 'fill'))) return false;
  const target = readCiTarget(t, after + 1);
  return target.isUseful && !target.asksForLife;
}

// "Upgrade the life belt to an ES belt" replaces it, "upgrade the belt to one with life" asks for it.
function scoreCiUpgrade(t, v, mention) {
  const between = t.slice(v + 1, mention.start);
  if (between[0] === 'from') return -1;
  if (between.some((tok) => /^(?:to|into|with|for|by)$/.test(tok))) return 1;
  let after = mention.end;
  while (CI_ITEM_WORDS.has(t[after]) || CI_OTHER_SLOTS.has(t[after])) after += 1;
  if (/^(?:to|into|for|with)$/.test(t[after] || '')) {
    const target = readCiTarget(t, after + 1);
    if (target.isUseful && !target.asksForLife) return -1;
  }
  return mention.item && mention.kind !== 'flask' ? 0 : 1;
}

// "Your current ring gives life" and "cheap rings often have life" report what is there.
function isCiReport(t, v) {
  let from = v;
  while (from > 0 && !CI_COMMA_TOKENS.has(t[from - 1]) && !isCiBreak(t[from - 1])) from -= 1;
  const subject = t.slice(from, v);
  return subject.some((tok) => CI_REPORT_WORDS.has(tok)) && subject.some((tok) => !CI_REPORT_WORDS.has(tok) && !CI_TRANSPARENT_ADVERBS.has(tok) && !CI_DETERMINERS.has(tok)) &&
    !subject.some((tok) => /^(?:should|could|can|must|to|want|need|ensure|will|would|new|please)$/.test(tok));
}

function scoreCiVerb(t, verb, mention) {
  const v = verb.idx;
  const leadIn = t.slice(Math.max(0, v - 5), v);
  const spendsOn = verb.base === 'spend' && t.slice(v + 1, mention.start).some((tok) => tok === 'on' || tok === 'into' || tok === 'in');
  const until = leadIn.includes('until') && !t.slice(v + 1, mention.start).some((tok) => CI_BETWEEN_NEGATORS.has(tok));
  if (verb.base === 'set' && /^filters?$/.test(t[mention.end] || '')) {
    return t.slice(mention.end).some((tok) => /^(?:0|zero|off|empty|none|blank)$/.test(tok)) !== (countCiInversions(t, v, verb.form) % 2 === 1) ? -1 : 1;
  }
  if (verb.base === 'set' && /^(?:[a-z]+ ){0,6}to \d/.test(t.slice(mention.end).join(' '))) { // "Set the minimum life in the trade search to 80"
    return Number.parseFloat(t.slice(t.indexOf('to', mention.end) + 1).join('')) > 1 ? 1 : -1;
  }
  if (spendsOn && (verb.form === 's' || (verb.form === 'bare' && leadIn.includes('your') && !leadIn.includes('you')))) return 0; // "Your boots spend a suffix on life"
  if (/^(?:leave|keep)$/.test(verb.base) && /^(?:negative|uncapped|low)$/.test(t[mention.end] || '')) return countCiInversions(t, v, verb.form) % 2 ? 1 : 0;
  if (verb.base === 'keep' && t[mention.end] === 'from') return 0; // "keeps your life from changing"
  if (verb.base === 'leave' && /^(?:where|as|allocated)$/.test(t[mention.end] || '')) return countCiInversions(t, v, verb.form) % 2 ? -1 : 1;
  if (verb.cls === 'neutral' && !spendsOn) {
    if (until) return 1; // "reroll until you see life"
    // "Never leave town without a Life Flask"
    return t.slice(v + 1, mention.start).includes('without') && countCiInversions(t, v, verb.form) % 2 ? 1 : 0;
  }
  if (/^(?:s|ed)$/.test(verb.form) && t.slice(Math.max(0, v - 3), v).some((tok) => tok === 'ci' || tok === 'keystone') && !/^(?:need|want|require)$/.test(verb.base)) return 0;
  if (verb.cls === 'waste') return -1;
  if (t[v - 1] === 'to' && t[v - 2] === 'used') return 0; // "the prefix that used to hold life"
  if (verb.base === 'offer' && verb.form === 'ed') return 0;
  // "The Tangle regains life while its roots are up": no item and not the player.
  if (/^(?:regain|recover|regenerate)$/.test(verb.base) && verb.form === 's' && t[0] === 'the' &&
    !t.slice(0, v).some((tok) => isCiItemWord(tok) && !CI_DETERMINERS.has(tok))) return 0;
  const relativeAt = findCiRelativePronoun(t, v);
  if (relativeAt > 0) {
    // In "remove any anoint that grants life" or "boots that lack life", the verb choosing the item decides.
    const outer = { ...mention, start: relativeAt };
    const chooser = findCiGoverningVerb(t, outer);
    if (chooser && /^(?:start|upgrade|improve|fix)$/.test(chooser.base) && !t.slice(chooser.idx, relativeAt).includes('to')) return chooser.base === 'start' ? 0 : -1;
    if (chooser && !/^(?:copula|have|neutral)$/.test(chooser.cls)) {
      const lacks = (verb.cls === 'lack' ? 1 : 0) + t.slice(relativeAt + 1, mention.start).filter((tok) => CI_BETWEEN_NEGATORS.has(tok)).length;
      return scoreCiVerb(t, chooser, outer) * (lacks % 2 ? -1 : 1);
    }
    if (t.slice(relativeAt + 1, v).some((tok) => /^(?:still|already|currently)$/.test(tok))) return 0; // "upgrade the ring that still has life"
  }
  let sign;
  if (verb.cls === 'copula') {
    const lead = t.slice(Math.max(0, v - 8), v);
    const about = lead.slice(lead.findLastIndex((tok) => isCiBreak(tok) || tok === ',') + 1);
    const compared = t.slice(v + 1, mention.start);
    const isWeakest = about.some((tok) => CI_WEAKEST_WORDS.has(tok)) && !about.some((tok) => CI_SPACE_WORDS.has(tok));
    // "never be without a Life Flask", "the open prefix should become life", "that is 170 more life for 5 Exalted"
    if (t[v] === 'be' || t[v] === 'become' || (/^(?:that|this|it)$/.test(t[v - 1] || '') && t.slice(mention.start, mention.end).some((tok) => /^(?:more|extra|additional)$/.test(tok)))) sign = 1;
    else if (/\b(?:(?:worse|weaker) than|inferior to|less)\b/.test(compared.join(' '))) return countCiInversions(t, v, verb.form) % 2 ? -1 : 1;
    else if (isWeakest) sign = mention.item || t.slice(mention.end).some((tok) => CI_ACCEPTED_WORDS.has(tok)) ? 0 : 1; // "Your weakest stat is chaos resistance"
    else if (t[v - 1] === 'there' || /^(?:what|how|why|where)$/.test(t[v - 1] || '')) sign = 0;
    else if (about.some((tok) => CI_WORTHLESS_WORDS.has(tok))) sign = -1;
    else sign = [...about, ...t.slice(v + 1, mention.end + 3)].some((tok) => CI_GOAL_WORDS.has(tok) || CI_WORTHWHILE_WORDS.has(tok)) ? 1 : 0;
  } else if (verb.cls === 'have') {
    const lead = t.slice(Math.max(0, v - 6), v);
    if (lead.some((tok) => /^(?:should|could|can|must|to|want|need|ensure)$/.test(tok)) || lead.length === 0) sign = 1;
    else if (isCiReport(t, v)) sign = 0;
    else sign = lead.some((tok) => /^(?:you|your|already|currently|current|i|my)$/.test(tok)) && !lead.includes('new') ? 0 : 1;
  } else if (verb.cls === 'lack') {
    sign = t.slice(mention.end).some((tok) => /^(?:fine|ok|okay|normal|expected|irrelevant|intended)$/.test(tok)) ? 0 : 1;
  } else if (verb.cls === 'swap') {
    const movedAway = t.slice(v + 1, mention.start).some((tok) => /^(?:from|outof|off)$/.test(tok));
    sign = t[v + 1] === 'in' || (!movedAway && isCiPlacement(t, verb, mention.end)) ? 1 : ciSwapSign(t, v, mention);
  } else if (verb.cls === 'divest') {
    sign = -1;
    for (let i = v + 1; i < mention.start; i += 1) {
      if (t[i] === 'infavorof' || (/^(?:for|into)$/.test(t[i]) && !/^(?:avoid|ignore)$/.test(verb.base))) sign = 1;
    }
    if (verb.base === 'drop' && isCiPlacement(t, verb, mention.end)) sign = 1;
  } else if (verb.cls === 'aspect') {
    sign = -1;
  } else if (verb.cls === 'beat') {
    // "ES beats life" compares two stats, "beat the boss with more life" is about a fight.
    const against = t.slice(v + 1, mention.start);
    const means = against.findIndex((tok) => /^(?:with|by|through|using)$/.test(tok));
    sign = means >= 0 && !against.slice(0, means).some((tok) => !CI_DETERMINERS.has(tok) && isCiItemWord(tok)) ? 1 : -1;
  } else if (verb.cls === 'sink' || (verb.base === 'go' && t.slice(v + 1, mention.start).some((tok) => /^(?:below|under)$/.test(tok)))) {
    sign = t.slice(v + 1, mention.start).some((tok) => /^(?:below|under)$/.test(tok)) ? -1 : 0;
  } else {
    sign = 1;
    const between = t.slice(v + 1, mention.start);
    if (verb.base === 'upgrade') sign = scoreCiUpgrade(t, v, mention);
    if (verb.base === 'go' && between.includes('from')) sign = 0; // "Going from 90 life to none"
    if (between.some((tok) => tok === 'outof' || tok === 'off')) sign = -1;
    if (/^(?:take|pull|shift)$/.test(verb.base) && (between.includes('from') || between[0] === 'out')) sign = -1;
    if (/^(?:path|go|travel|route|reroute)$/.test(verb.base) && between.some((tok) => /^(?:around|past|through)$/.test(tok))) sign = 0;
    if (/^(?:off|out|outof|away|aside)$/.test(t[mention.end] || '') && (verb.base === 'take' || !/^(?:hand|the)$/.test(t[mention.end + 1] || ''))) sign = -1;
    // "You took 3 life nodes", "your ring rolled life", "you are still wearing a Life Flask" report the current build.
    if (verb.form === 'ed' && leadIn.some((tok) => /^(?:you|your|have|has|already|currently|i)$/.test(tok))) sign = 0;
    if ((verb.form === 's' || (verb.form === 'bare' && leadIn.includes('your') && !leadIn.includes('you'))) &&
      !/^(?:need|want|require|benefit|recommend|suggest|advise)$/.test(verb.base) && isCiReport(t, v)) sign = 0;
    if (verb.form === 'ing' && /\b(?:is|are) (?:(?:still|already|currently|now) )?$/.test(`${leadIn.join(' ')} `)) sign = 0;
    if (/^(?:wear|run|use|carry|equip)$/.test(verb.base) && /\byou (?:still|already|currently) $/.test(`${leadIn.join(' ')} `)) sign = 0;
    const roller = /^(?:can|may|also|often)$/.test(t[v - 1] || '') ? t[v - 2] : t[v - 1];
    if (verb.base === 'roll' && (CI_OTHER_SLOTS.has(roller) || CI_SPACE_WORDS.has(roller)) && !/^(?:on|for)$/.test(t[0])) sign = 0; // "Gloves can roll life, evasion or ES"
    if (verb.base === 'apply' && /^to (?:your )?es\b/.test(t.slice(mention.end, mention.end + 3).join(' '))) sign = 0;
  }
  if (sign === 0) return 0;

  let negated = false;
  for (let i = v + 1; i < mention.start; i += 1) {
    if (/^(?:but|plus|also|with|more)$/.test(t[i])) negated = false;
    else if (CI_BETWEEN_NEGATORS.has(t[i])) negated = true;
  }
  if (/^(?:zero|0)$/.test(t.slice(mention.start, mention.end).findLast((tok) => tok === 'zero' || isCiNumber(tok)) || '')) negated = !negated;
  if (losesCiComparison(t, v, mention, verb)) {
    if (sign < 0 && t.slice(v, mention.start).includes('before')) return 0; // "Hits remove Energy Shield before life"
    negated = true;
  }
  if (negated) sign = -sign;
  if (countCiInversions(t, v, verb.form) % 2) sign = -sign;
  // "The risk is that you roll life", "this may add life"
  if (/\b(?:risk|downside|danger|drawback|catch|problem)\b(?: [a-z]+){0,4} is (?:[a-z]+ ){0,3}$/.test(`${t.slice(0, v).join(' ')} `)) sign = -sign;
  if (sign > 0 && /^(?:may|might)$/.test(t[v - 1] || '') && /^(?:give|offer|add|roll|grant|provide|land|hit|gain)$/.test(verb.base) && !/^(?:you|we)$/.test(t[v - 2] || '')) return 0;
  return sign > 0 && verb.cls === 'divest' && verb.form === 's' ? 0 : sign; // "It removes ES instead of life"
}

// A later "refund them" / "put it in your Helmet" decides what the player is really told to do with the mention.
function isCiPronounObject(t, i) {
  if (t[i] === 'it' || t[i] === 'them') return true;
  const next = t[i + 1];
  if (t[i] === 'more' && next === 'of' && /^(?:it|them|that|this)$/.test(t[i + 2] || '')) return true;
  if (/^(?:some|more|any)$/.test(t[i] || '')) return next === undefined || CI_COMMA_TOKENS.has(next);
  if (/^an?$/.test(t[i] || '') && /^(?:new|better|bigger|stronger)$/.test(next || '') && t[i + 2] === 'one') return true;
  return /^(?:those|that|these|one)$/.test(t[i] || '') &&
    (next === undefined || CI_COMMA_TOKENS.has(next) || isCiBreak(next) || /^(?:and|or|in|into|on|onto|to|from|for|with|instead|off|out|entirely|completely|first|now)$/.test(next));
}

function scoreCiPronounFollowUp(t, mention, current) {
  for (let i = mention.end; i < Math.min(t.length - 1, mention.end + 30); i += 1) {
    const verb = CI_VERBS.get(t[i]);
    if (!verb || !isCiPronounObject(t, i + 1) || (/^an?$/.test(t[i + 1]) && !mention.named)) {
      // Another object in between ("grab a Mana Flask and use it") means the pronoun is no longer about the mention.
      if (verb && verb.cls === 'invest' && verb.form !== 'ed' && t[i - 1] !== 'to' && i > mention.end) return null;
      continue;
    }
    if (/^(?:neutral|aspect|lack|beat|sink)$/.test(verb.cls) || /^(?:ci|keystone)$/.test(t[i - 1] || '')) continue;
    if (verb.base === 'upgrade' && !mention.named) {
      const target = /^(?:to|into|for|with)$/.test(t[i + 2] || '') ? readCiTarget(t, i + 3) : null;
      if (target ? target.isUseful && !target.asksForLife : mention.item) return { sign: -1, slotsFrom: i + 2 };
    }
    // "..., but the ES and cast speed carry it": somebody else's verb is no instruction.
    if (verb.cls === 'invest' && verb.form === 'bare' && i > mention.end && !CI_INSTRUCTION_LEADS.has(t[i - 1])) continue;
    if (verb.cls === 'invest' || isCiPlacement(t, verb, i + 2)) {
      // Refunded passive points are free to be "put into Energy Shield"; only an item can be put back on.
      if (current < 0 && (!mention.named || !CI_PLACE_VERBS.has(verb.base))) return null;
      return { sign: countCiInversions(t, i, verb.form) % 2 ? -1 : 1, slotsFrom: i + 2 };
    }
    return { sign: countCiInversions(t, i, verb.form) % 2 ? 1 : -1, slotsFrom: i + 2 };
  }
  return null;
}

// Body Runes give Energy Shield on Wands and Staves, and Life (or Life Leech) everywhere else.
function readCiSlots(tokens) {
  const slots = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok === 'from' || tok === 'outof') {
      i += 1;
      while (CI_DETERMINERS.has(tokens[i])) i += 1;
      continue;
    }
    if (CI_CASTER_SLOTS.has(tok)) slots.push('caster');
    else if (CI_GENERIC_WEAPON_SLOTS.has(tok)) slots.push('weapon');
    else if (CI_OTHER_SLOTS.has(tok) || CI_ALL_SLOTS.has(tok)) slots.push('other');
  }
  return slots;
}

/**
 * Collects the slots a rune is put into, starting right behind its name. "..., then your gloves", "plus one in the boots"
 * and "Do the same with the helmet." add slots without naming the rune again, also in the sentences that follow.
 */
function readCiRuneSlots(tokens, following = []) {
  const slots = [];
  let isDone = false;
  const readNextSlots = (t, i) => {
    let found = t.slice(i, i + 40).join(' ').match(CI_NEXT_SLOTS_RE)?.[0].trim().split(' ') || [];
    const rest = t.slice(i + found.length, i + found.length + 12).join(' ');
    // "In your wand" right behind the rune is its own slot, whatever comes next. "For the gloves, ..." opens a new topic.
    const topic = found.findLastIndex((tok) => /^(?:in|into|on|onto|for)$/.test(tok));
    const opensTopic = topic > 0 || t !== tokens || tokens.slice(0, i).some((tok) => /^(?:,|while|whereas|and|but)$/.test(tok));
    if (found.length && opensTopic && opensOtherTopic(rest) && !CI_NEXT_SLOTS_RE.test(rest.slice(2))) {
      const isList = found[topic] !== 'for' && found[topic - 1] === 'and' && found[topic - 2] !== ',';
      if (!isList || CI_OTHER_RUNE_RE.test(rest)) {
        found = found.slice(0, Math.max(0, topic));
        isDone = true;
      }
    }
    slots.push(...readCiSlots(found));
    return found.length;
  };
  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];
    // The text goes on about another rune, item or task.
    if (/^(?:runes?|cores?|bodyrune|jiquanicore)$/.test(tok)) return slots;
    const read = readNextSlots(tokens, i);
    if (isDone) return slots;
    if (read) { i += read; continue; }
    const startsStatement = /^(?:,|and)$/.test(tok) && readCiSlots(tokens.slice(i + 1, i + 4).filter((word) => !CI_DETERMINERS.has(word) && !/^(?:in|on|for)$/.test(word)).slice(0, 1)).length;
    if (/^(?:then|but|plus|so|while|whereas|though|although)$/.test(tok) || CI_BETWEEN_NEGATORS.has(tok) || startsStatement ||
      (slots.length && CI_RUNE_LIST_WORDS.has(tok)) || (CI_VERBS.has(tok) && !/^(?:go|goes|focus|slot|slots|gains?|gives?|grants?|adds?|provides?)$/.test(tok))) return slots;
    if (tok === 'from' || tok === 'outof') {
      i += 1;
      while (CI_DETERMINERS.has(tokens[i])) i += 1;
    } else if (!slots.length) slots.push(...readCiSlots([tok]));
    i += 1;
  }
  for (const next of following) {
    let at = 0;
    for (let read = 1; read && !isDone && at < next.length; at += read) read = readNextSlots(next, at);
    if (isDone || at < next.length) break;
  }
  return slots;
}

/** The slots named right before a rune: "In your gloves put a Body Rune", "First the wand, then the helmet: a Body Rune each". */
function readCiSlotsBefore(t, end) {
  const isSlot = (tok) => readCiSlots([tok]).length > 0;
  let i = end - 1;
  let verbs = 0;
  while (i >= 0 && !isSlot(t[i]) && (/^(?:,|:|and|with|of|both|each|whatever|any|same|other|another|second|spare|extra|leftover|remaining|more)$/.test(t[i]) || CI_DETERMINERS.has(t[i]) || CI_AMOUNT_WORDS.has(t[i]) ||
    CI_TRANSPARENT_ADVERBS.has(t[i]) || CI_LINK_WORDS.has(t[i]) || (CI_VERBS.has(t[i]) && (verbs += 1) < 2))) i -= 1;
  if (!isSlot(t[i])) return { slots: [], opensClause: false };
  const last = i;
  while (i >= 0 && (isSlot(t[i]) || CI_DETERMINERS.has(t[i]) || /^(?:,|and|or|then|plus|also|first|next|later|body|slots?|sockets?|both)$/.test(t[i]))) i -= 1;
  // "Upgrade the gloves and put a Body Rune in the wand": there the gloves belong to another verb.
  const opensClause = i < 0 || (/^(?:in|into|on|onto|to|for)$/.test(t[i]) && (i === 0 || /^(?:,|:|and|then|but|first|next|now|also)$/.test(t[i - 1])));
  // "Put an Iron Rune in the gloves, and the wand gets a Body Rune"
  const isShared = !opensClause && /\b(?:runes?|cores?|goes|go|belongs?) (?:in|into|on|onto|to|for)$/.test(t.slice(0, i + 1).join(' '));
  const from = isShared ? t.slice(0, last).findLastIndex((tok) => /^(?:,|and|then)$/.test(tok)) : i;
  return { slots: readCiSlots(t.slice(Math.max(i, from) + 1, last + 1)), opensClause };
}

/** "Gloves next: they get a Body Rune", "Now the gloves. It gets one too": the slots a pronoun in front of the rune stands for. */
function readCiSubjectSlots(lead, previous) {
  const subject = lead.findLastIndex((tok) => /^(?:it|they|these|those|both)$/.test(tok));
  if (subject < 0 || !lead.slice(subject + 1).every((tok) => CI_VERBS.has(tok) || CI_DETERMINERS.has(tok) || CI_AMOUNT_WORDS.has(tok) || CI_TRANSPARENT_ADVERBS.has(tok) || /^(?:should|can|could|will|must|also|each|both)$/.test(tok))) return null;
  const own = readCiSlots(lead.slice(0, subject));
  const slots = own.length ? own : readCiSlots(previous);
  return slots.length ? { slots: lead[subject] === 'it' ? slots.slice(-1) : slots, opensClause: true } : null;
}

function isCasterWeaponSlotContext(slotContext = '') {
  const words = String(slotContext || '').toLowerCase().replace(/energy shields?/g, ' ').match(/[a-z]+/g) || [];
  const slots = readCiSlots(words);
  return slots.includes('caster') && !slots.includes('other');
}

function isCasterOnlyBodyRune(t, mention, placement, { previous = [], following }, slotContext) {
  let slots = readCiRuneSlots(placement.tokens.slice(placement.from), following);
  if (placement.tokens === t && placement.from === mention.end) {
    const before = readCiSubjectSlots(t.slice(0, mention.start), previous) || readCiSlotsBefore(t, mention.start);
    if (!slots.length && !before.slots.length) before.slots = readCiSlots(t.slice(0, mention.start));
    if (!slots.length || before.opensClause) slots = [...before.slots, ...slots];
  }
  if (!slots.length && previous.some((tok) => /^sockets?$/.test(tok))) slots = readCiSlots(previous); // "Your wand has an open socket. Use a Body Rune."
  if (!slots.length) return isCasterWeaponSlotContext(slotContext);
  if (slots.includes('other')) return false;
  return slots.includes('caster') || isCasterWeaponSlotContext(slotContext) || t.includes('es');
}

// Advice for a character that is NOT using CI ("until you take Chaos Inoculation, keep your Life Flask").
function isAboutNonCiBuild(t, mention) {
  for (let i = 0; i < t.length; i += 1) {
    if (t[i] === 'ci') {
      const lead = [];
      for (let j = i - 1; j >= Math.max(0, i - 8) && !CI_COMMA_TOKENS.has(t[j]); j -= 1) lead.unshift(t[j]);
      if (lead.some((tok) => /^(?:without|before|until|unless)$/.test(tok))) return true;
      if ((lead.some((tok) => /^(?:if|once|when|after)$/.test(tok)) || (t[0] === 'should' && CI_SUBJECTS.has(t[1]))) &&
        lead.some((tok) => tok === 'not' || tok === 'nolonger' || tok === 'leave' || tok === 'disable' || tok === 'outof' || CI_VERBS.get(tok)?.cls === 'divest')) return true;
      if (lead[lead.length - 1] === 'non' && (/^(?:for|on|in|as)$/.test(lead[lead.length - 2] || '') || !t.slice(i, mention.start).includes(','))) return true;
    }
    if (i < mention.start && /^(?:builds|characters|players|people|setups)$/.test(t[i]) &&
      t.slice(Math.max(0, i - 3), i).some((tok) => /^(?:most|other|some|many|normal|ordinary|usual|average|standard|regular|typical|life|based|hybrid)$/.test(tok)) &&
      !t.slice(i, mention.start).some((tok) => tok === ',' || tok === 'you' || tok === 'your')) return true;
    if (i > mention.end && (/^(?:alt|alts)$/.test(t[i]) || (/^(?:character|build|player)$/.test(t[i]) && /^(?:another|other|different|next|second)$/.test(t[i - 1])))) return true;
    if (i > mention.end && /^(?:builds|characters|players)$/.test(t[i]) && /^(?:most|other|some|many|normal|ordinary|usual|average|standard|regular|typical|life|based|hybrid)$/.test(t[i - 1]) &&
      /^(?:for|on|in|to|which|that)$/.test(t[i - 2] || '')) return true;
    if (i >= mention.end && t[i] === 'not' && t[i + 1] === 'yours') return true;
    if (i > mention.end && /^(?:to|for)$/.test(t[i]) && (t[i + 1] === 'others' || (t[i + 1] === 'someone' && t[i + 2] === 'else'))) return true;
  }
  return false;
}

function isInsideCiCondition(t, mention, verb) {
  let start = -1;
  for (let i = mention.start - 1; i >= 0 && t[i] !== ',' && t[i] !== 'then'; i -= 1) {
    if (/^(?:if|when|whenever|unless|whether|once|where|wherever)$/.test(t[i])) { start = i; break; }
  }
  if (start < 0 || /^(?:possible|needed|necessary|in|available|able|desired|applicable)$/.test(t[start + 1] || '')) return false;
  if (!verb || verb.idx < start || verb.form !== 'bare') return true;
  // "if you have low ES take more life": a bare verb after a complete condition starts the actual instruction.
  const earlierVerb = t.slice(start + 1, verb.idx).some((tok) => CI_VERBS.has(tok) || CI_LINK_WORDS.has(tok));
  const prev = t[verb.idx - 1];
  if (t[start] === 'unless' && verb.cls === 'invest') return false;
  return !earlierVerb || CI_SUBJECTS.has(prev) || CI_LINK_WORDS.has(prev) || CI_TRANSPARENT_ADVERBS.has(prev) || CI_NEGATORS.has(prev) || prev === 'and' || prev === 'or';
}

function findCiPredicateStart(t, mention, verb) {
  let passedComma = false;
  let listed = false;
  for (let i = mention.end; i < Math.min(t.length, mention.end + 14); i += 1) {
    if (CI_SUBJECTS.has(t[i])) {
      // "keep the life nodes you already have" ends with a relative clause; "any life you roll is wasted" does not.
      if (verb) return -1;
      i += 1;
      while (CI_TRANSPARENT_ADVERBS.has(t[i]) || t[i] === 'nolonger' || t[i] === 'can' || t[i] === 'may') i += 1;
      if (CI_COMMA_TOKENS.has(t[i]) || isCiBreak(t[i])) return -1;
      continue;
    }
    if (t[i] === ',' && /^(?:not|insteadof)$/.test(t[i + 1] || '')) {
      const close = t.indexOf(',', i + 1);
      if (close > 0 && close - i < 7) { i = close; continue; }
    }
    if (t[i] === ':') return i + 1;
    if (t[i] === 'do' && /^(?:the|so|likewise)$/.test(t[i + 1])) return -1; // "do the same with the gloves"
    if (!verb && (t[i] === ',' || t[i] === 'and' || t[i] === 'or')) { listed = listed || t[i] !== ','; passedComma = true; continue; }
    if (!verb && /^(?:leech|regen|flask|flasks|focus|roll|rolls|craft|crafts)$/.test(t[i])) continue;
    // "life regen, life leech and life flasks are useless": the verdict covers the whole list.
    if (CI_LINK_WORDS.has(t[i]) || t[i] === 'nolonger' || isCiLooksWord(t, i)) return passedComma && !listed ? -1 : i;
    if (CI_COMMA_TOKENS.has(t[i]) || isCiBreak(t[i]) || /^(?:and|or|as|to|that|until|while|before|after|wherever|whenever|there)$/.test(t[i]) || CI_VERBS.has(t[i])) return -1;
  }
  return -1;
}

// Said after the stat itself: "60 life you cannot use", "55 life, which you can ignore".
const CI_REJECTED_AFTER_RE = /^(?:, )?(?:(?:but|and) )?you should not(?= ?$| ,)|^(?:, )?(?:(?:that|which) )?(?:you )?(?:(?:(?:can|do|does|will|would) (?:not|never)|never|nolonger) (?:(?:actually|even|really) )?(?:need|use|want|benefit|matter)|(?:can|could|should|may) (?:(?:just|safely) )?(?:ignore|skip|disregard|refund|drop|remove|replace|sell|trade))\b/;
// A remark that turns "this item has life" into a reason against the item, or into a side note.
const CI_DRAWBACK_RE = /^(?:.* )?(?:, but|but|however|so (?:just )?(?:avoid|skip|ignore|compare|go|sell|choose|pick|look|replace|swap|drop|refund|unallocate|remove|(?:use|take)(?! (?:it|them|this|that|these|those)\b))|(?:which|that) means it (?:adds|gives|does) (?:almost |nearly )?(?:no|nothing|little))\b/;

/** In "keep the ring because it has life" the reason decides nothing on its own: the verb before it does. */
function scoreCiReason(t, mention, verb) {
  let start = verb.idx - 1;
  while (start > 0 && !/^(?:because|since|although|though|:|\(|,|and|but)$/.test(t[start])) start -= 1;
  const link = t[start];
  if (!/^(?:because|since|although|though|:|\()$/.test(link) || !/^(?:it|its|they|their|this|that|these|those|both)$/.test(t[start + 1])) return null;
  if (link === 'although' || link === 'though') return 0;
  const claim = t.slice(0, start);
  if (claim.some((tok) => /^(?:cheap|cheaper|cheapest|affordable|inexpensive|expensive|costly|price|priced)$/.test(tok))) return 0;
  // "Your gloves are the next upgrade because they have life": the reason to replace an item, not to look for one like it.
  if (claim.includes('your') && claim.some((tok) => CI_WEAKEST_WORDS.has(tok) || /^(?:next|first|upgrade)$/.test(tok)) && !claim.some((tok) => /^(?:this|that|these|new|an?)$/.test(tok))) {
    return t.slice(verb.idx + 1, mention.start).some((tok) => CI_BETWEEN_NEGATORS.has(tok)) ? 1 : 0;
  }
  const outer = { ...mention, start };
  const main = findCiGoverningVerb(t, outer);
  if (main?.form === 'bare' && main.cls !== 'neutral') return scoreCiVerb(t, main, outer) * scoreCiVerb(t, verb, mention);
  return scoreCiPredicate(t.slice(0, start), 0) < 0 ? 0 : null; // "It does nothing here, since it restores life"
}

const CI_HARM = '(?:die|dies|dying|died|killed|kills?|squishy|fragile|oneshot|deaths?|hurts?|melts?|problem)';
const CI_HARM_BLAMED_RE = new RegExp(`(?<!not )\\b${CI_HARM}\\b(?: [^,:]+)? (?<!not )(?:because|since|from|with|due|without)\\b[^,:]*$`);
const CI_HARM_EXPLAINED_RE = new RegExp(`^(?:[a-z]+ ){0,4}(?:, )?(?:and )?(?:(?:which|that|this) )?(?:is|explains?) (?!.*\\bnot?\\b).*\\b${CI_HARM}\\b`);

// "You die because you have no life", "None of your gear has life, that is why you feel squishy" and "More life would stop
// the one-shots" argue for the stat they say is missing.
function isCiCauseOfDeath(t, mention) {
  const before = t.slice(0, mention.start).join(' ');
  const after = t.slice(mention.end, mention.end + 14).join(' ');
  const isMissing = /\b(?:no|none|neither|little|low|lack|lacking|insufficient|without)(?: (?!(?:es|mana|damage|and|insteadof)\b)[a-z]+){0,5}$/.test(before) ||
    /^(?:is|are) (?:(?:so|too|very|far|really) )*(?:low|small|tiny|bad|negative|(?:only|just|at) (?:- )?\d|- \d)/.test(after);
  if (isMissing && (CI_HARM_BLAMED_RE.test(before) || CI_HARM_EXPLAINED_RE.test(after))) return true;
  if (/^(?:is|are) (?:the reason|why|what)\b/.test(after) && CI_HARM_EXPLAINED_RE.test(after)) return true;
  if (/^(?:would|will|could|can|should) (?:stop|prevent|fix|solve|end)\b/.test(after) && t.slice(mention.start, mention.end).some((tok) => /^(?:more|extra|additional)$/.test(tok))) return true;
  // "There is no point in damage if you have no life."
  return /\b(?:no point|pointless|useless|worthless|nothing)\b[^,:]*\b(?:without|(?:if|when) you (?:lack|have (?:no|little|low)))$/.test(before) && !/\b(?:life|flasks?|resistance)\b/.test(before);
}

// "With that keystone your life regeneration applies to Energy Shield."
const CI_FEEDS_ES_RE = /^(?:(?:also|then|now|instead|will|is|are|can) )*(?:appl(?:y|ies|ied)|counts?|recovers?|restores?|recharges?|refills?|goes|added|transferred) (?:instead )?(?:to |into |as |towards? )?(?:your )?es\b/;

/** Scores one mention: 1 = tells the player to invest in it, -1 = tells them not to, 0 = only describes it. */
function scoreCiMention(t, mention) {
  if (mention.described || mention.slotNoun) return { sign: 0 };
  if (isAboutNonCiBuild(t, mention)) return { sign: 0 };
  if (/\b(?:not|only|just|mostly|mainly|partly) (?:because|due|thanks|from)\b[^,:]*$/.test(t.slice(0, mention.start).join(' '))) return { sign: 0 };
  if (isCiCauseOfDeath(t, mention)) {
    // "Your companion dies because it has too little life"
    const isAlly = t.slice(0, mention.start).findLastIndex((tok) => CI_MINION_WORDS.has(tok)) > t.lastIndexOf('you', mention.start);
    return { sign: isAlly ? 0 : 1 };
  }
  if (/\b(?:earlier|before|previously|originally)\b.*\b(?:i|we) (?:told|suggested|recommended|advised|said)\b[^,:]*$/.test(t.slice(0, mention.start).join(' '))) return { sign: 0 };
  // In "a Body Rune adds 40 life" the life decides, and "makes your life leech recover Energy Shield" is no advice.
  if (/(?:rune|core|essence)$/.test(mention.kind) && /^(?:only )?(?:adds?|gives?|grants?|provides?) (?:[\d+%]+ )*life\b/.test(t.slice(mention.end, mention.end + 6).join(' '))) return { sign: 0 };
  // "Reserve Body Runes for the wand, since they add life in gloves": the slots of the rune decide here.
  if (mention.kind === 'life' && /\bbodyrune\b.*\b(?:it|they|these|those|which) (?:only |just )?(?:adds?|gives?|grants?|provides?)$/.test(t.slice(0, mention.start).join(' '))) return { sign: 0 };
  if (/^(?:makes?|lets?)$/.test(t[mention.start - 1] || '')) {
    // "Never let your chaos resistance fall below 60%"
    const isPriority = /^(?:your|the|a|an) (?!last|lowest)(?:[a-z]+ ){0,2}(?:priority|goal|focus|target|aim)\b/.test(t.slice(mention.end, mention.end + 5).join(' '));
    if (isPriority) return { sign: CI_NEGATORS.has(t[mention.start - 2]) ? -1 : 1 };
    const mayNotFall = CI_NEGATORS.has(t[mention.start - 2]) && /^(?:fall|dip|sink|go|get|stay)$/.test(t[mention.end] || '') && /^(?:below|under|negative|low|too)$/.test(t[mention.end + 1] || '');
    return { sign: mayNotFall ? 1 : 0 };
  }
  const verb = findCiGoverningVerb(t, mention);
  if (CI_REJECTED_AFTER_RE.test(t.slice(mention.end, mention.end + 9).join(' '))) return { sign: -1 };
  if (mention.archetype && verb?.cls !== 'invest' && verb?.cls !== 'swap') return { sign: 0 };
  // "sets your life to 1", "makes life regen useless", "80 life converted to Energy Shield"
  let i = mention.end;
  while (/^(?:to|at|as|only|just|exactly|locked|fixed|permanently|always|=)$/.test(t[i] || '') && i < mention.end + 4) i += 1;
  if (i > mention.end && /^(?:1|one)$/.test(t[i] || '') && t[i + 1] !== '%') return { sign: -1 };
  if (CI_WORTHLESS_WORDS.has(t[mention.end]) && !/^(?:off|out|nothing)$/.test(t[mention.end]) && verb?.cls !== 'divest') return { sign: -1 };
  if (t.slice(mention.end, mention.end + 4).some((tok) => tok === 'converted' || tok === 'conversion')) return { sign: 0 };
  if (CI_FEEDS_ES_RE.test(t.slice(mention.end, mention.end + 8).join(' ')) || isCiSpaceReuse(t, mention, verb)) return { sign: 0 };

  let sign;
  let fragment = false;
  const lead = t[mention.start - 1] || '';
  if ((mention.kind === 'chaosres' || lead === 'low') && /^(?:low|poor|negative|missing|uncapped)$/.test(lead) && !isInsideCiCondition(t, mention, verb)) {
    if (/^(?:worry|care|ignore|disregard|forget)$/.test(verb?.base || '')) return { sign: scoreCiVerb(t, verb, mention) };
    if (verb && t.slice(Math.max(0, verb.idx - 3), verb.idx).some((tok) => tok === 'can' || tok === 'may') && !CI_NEGATORS.has(t[verb.idx - 1])) return { sign: -1 }; // "You can safely run negative ..."
    return { sign: t.slice(mention.end).some((tok) => tok === 'not' || CI_ACCEPTED_WORDS.has(tok)) ? 0 : 1 };
  }
  // "You could wear -60% chaos resistance"
  if (lead === '-' && mention.kind === 'chaosres' && verb && /^(?:can|could|may)$/.test(t[verb.idx - 1] || '')) return { sign: -1 };
  const predicateAt = findCiPredicateStart(t, mention, verb);
  if (/^(?:that )?you (?:(?:still|really) )?(?:want|need)\b/.test(t.slice(mention.end, mention.end + 4).join(' ')) && !t.slice(0, mention.start).some((tok) => CI_NEGATORS.has(tok)) &&
    !/^(?:divest|swap)$/.test(verb?.cls)) {
    sign = 1; // "the life roll you want"
  } else if (!verb && (isCiException(t, mention) || losesCiComparison(t, -1, mention))) {
    sign = -1;
  } else if (verb && isInsideCiCondition(t, mention, verb)) {
    // "If the exalt misses life, annul and try again", "Once the wand has its Body Rune, give the gloves one too"
    const comma = t.indexOf(',', mention.end);
    const repeats = mention.kind === 'bodyrune' && comma > 0 && scoreCiVerb(t, verb, mention) > 0 && readCiRuneSlots(t.slice(comma)).length > 0;
    sign = repeats || (verb.cls === 'lack' && /^,.*\b(?:again|reroll|annul|repeat|continue)\b/.test(t.slice(mention.end).join(' '))) ? 1 : 0;
  } else if (!verb && isInsideCiCondition(t, mention, null)) {
    sign = 0;
  } else if (/^(?:how|why|what|whether|where|which)$/.test(lead) && verb?.cls !== 'invest') {
    sign = 0;
  } else if (CI_WORTHLESS_WORDS.has(lead) && lead !== 'off' && lead !== 'out' && !CI_NEGATORS.has(t[mention.start - 2]) &&
    !(verb && verb.cls === 'divest' && countCiInversions(t, verb.idx, verb.form) % 2)) {
    sign = -1;
  } else if (predicateAt >= 0) {
    let about = scoreCiPredicate(t, predicateAt);
    // "A chaos resistance of -60% is risky" asks for more of it, "stacking life is risky" does not.
    if (/ (?:- \d|low |zero )/.test(` ${t.slice(mention.end, predicateAt).join(' ')} `) && t.slice(predicateAt, predicateAt + 6).some((tok) => /^(?:risky|dangerous|bad|terrible|awful|fatal|deadly|harmful)$/.test(tok))) {
      about = t.slice(predicateAt, predicateAt + 6).includes('not') ? -1 : 1;
    }
    if (about === 0 && t[predicateAt - 1] === ':' && /^\d\S* (?:% )?(?:\+|or (?:more|higher|better|above)|min\b|minimum\b)/.test(t.slice(predicateAt, predicateAt + 5).join(' '))) about = 1; // "Life: 80+"
    if (about > 0 && /^(?:was|were|made)$/.test(t[predicateAt])) about = 0; // "was useful while leveling"
    const until = verb && t.slice(verb.idx + 1, mention.start).includes('until');
    if (until && about === 0) about = 1;
    const governs = verb && !until && !t.slice(verb.idx + 1, mention.start).some((tok) => /^(?:,|:|that|as)$/.test(tok));
    if (governs && verb.form === 'bare' && t[predicateAt - 1] === ':') {
      sign = scoreCiVerb(t, verb, mention); // "Skip chaos resistance: you are immune" gives its reason after the colon.
    } else if (governs && verb.base !== 'ensure' && verb.cls !== 'copula' && verb.cls !== 'neutral') {
      const own = scoreCiVerb(t, verb, mention);
      // "Losing the 85 life hurts nothing", "Dropping life does not matter"
      if (own < 0 && /^(?:(?:will|would|does|do) )?(?:(?:cost|hurt|change|lose|mean|matter)s? (?:you )?(?:nothing|little|no)|not (?:matter|cost|hurt|change))\b/.test(t.slice(predicateAt, predicateAt + 6).join(' '))) return { sign: -1 };
      // "Stacking life is a mistake", "rings that give life are useless": the verdict is about doing the action.
      sign = about === 0 ? (verb.form === 'ing' || t[predicateAt - 1] === ':' ? own : 0) : (own || 1) * about;
    } else if (about === 0 && verb?.base === 'ensure') {
      sign = scoreCiVerb(t, verb, mention); // "Make sure your chaos resistance is positive"
    } else if (about === 0 && t[predicateAt - 1] === ':' && !isCiNumber(t[predicateAt])) {
      fragment = true;
      sign = 1; // "Body Runes: helmet, gloves, boots"
    } else {
      sign = lead === 'without' || lead === 'no' ? -about : about;
    }
  } else if (verb) {
    sign = scoreCiReason(t, mention, verb) ?? scoreCiVerb(t, verb, mention);
    if (sign < 0 && t[mention.end] === 'instead' && lead === ',') sign = 1;
    if (sign > 0 && t.some((tok) => tok === 'but' || tok === 'however') &&
      t.slice(0, verb.idx + 1).some((tok) => CI_ADVICE_SOURCES.has(tok)) && t.lastIndexOf('but') > mention.end) sign = 0;
  } else {
    const before = t.slice(Math.max(0, mention.start - 12), mention.start);
    const lastBreak = Math.max(...before.map((tok, idx) => (isCiBreak(tok) ? idx : -1)), -1);
    const near = before.slice(lastBreak + 1);
    const afterComma = near.slice(near.lastIndexOf(',') + 1);
    // "No mana, more life" starts a new item; "no life, leech or chaos resistance" does not.
    const isNegation = (tok) => (CI_NEGATORS.has(tok) && tok !== 'nor' && tok !== 'insteadof') || /^(?:less|fewer|anti|non|toomuch|except|excluding|minus)$/.test(tok);
    const scope = /^(?:more|extra|high|\+)$/.test(t[mention.start] || '') || afterComma.some(isNegation) ? afterComma : near;
    const negations = scope.filter(isNegation).length + (afterComma.includes('unlike') || losesCiComparison(t, -1, mention) ? 1 : 0);
    let tail = mention.end;
    while (tail < mention.end + 5 && t[tail] && !CI_COMMA_TOKENS.has(t[tail]) && !isCiBreak(t[tail]) && !CI_VERBS.has(t[tail])) tail += 1;
    // "Rares with life usually cost more" is a statement about them, not an entry of a shopping list.
    const isStatement = CI_VERBS.get(t[tail])?.cls === 'neutral' && /^(?:bare|s)$/.test(CI_VERBS.get(t[tail]).form) && tail > mention.end && !t.slice(tail + 1, tail + 4).some(isCiNumber);
    if (near.some((tok) => /^(?:before|previously|current|currently|was|old|from)$/.test(tok))) sign = 0;
    else if (t[mention.end] === 'switchto') sign = -1;
    else if (negations % 2) sign = -1;
    else if (near.some((tok) => CI_WORTHLESS_WORDS.has(tok))) sign = -1;
    else {
      fragment = true;
      sign = scoreCiPredicate(t, mention.end) || isStatement ? scoreCiPredicate(t, mention.end) : (mention.strong || /^(?:more|extra|higher)$/.test(t[mention.start]) || !t.some((tok) => CI_LINK_WORDS.has(tok)) ? 1 : 0);
    }
  }
  const opinion = t.slice(0, mention.start).join(' ');
  // "Do not listen to people who say life is useless", "I do not think life is important", "It is a myth that CI needs no life"
  if ((predicateAt >= 0 && /\bnot (?:listen to|believe|trust|think)\b/.test(opinion)) || /\ba myth that\b[^,]*$/.test(opinion)) sign = -sign;
  // "People say life is useless, but you should still take it"
  else if (sign < 0 && /\b(?:say|says|think|claims?|believe)\b/.test(opinion) &&
    /\bbut you (?:(?:should|must|do|still|really) )*(?:need|want|take|get|stack|keep|use) (?:it|them)\b/.test(t.slice(mention.end).join(' '))) sign = 1;
  const isInstruction = verb && verb.form === 'bare' && !(verb.idx > 0 && /^(?:give|grant|provide|add|roll|restore)$/.test(verb.base) && !/^(?:to|and|you|,|not|should|can|could|must|or)$/.test(t[verb.idx - 1]));
  const describesItem = Boolean(verb) && !isInstruction && !fragment && predicateAt < 0 && !/^(?:ing|ed)$/.test(verb.form);
  if (sign > 0 && !isInstruction) {
    // "Strength also gives life, which is useless here" explains the stat instead of recommending it.
    for (let j = mention.end; j < Math.min(t.length - 1, mention.end + 20); j += 1) {
      const isRemark = /^(?:which|that|it|this|they|these|those|both|all)$/.test(t[j]) || (/^(?:but|and|yet)$/.test(t[j]) && /^(?:is|are|do|does|has|have|gives?|adds?|will|can)$/.test(t[j + 1]));
      const isDenial = t[j - 1] === ',' && /^(?:neither|none)$/.test(t[j]);
      if ((isRemark || isDenial) && scoreCiPredicate(t, isDenial ? j : j + 1) < 0) { sign = 0; break; }
    }
    // "The wand gets a Body Rune, but put the leftovers in your gloves" goes on about the same rune.
    const goesOn = mention.kind === 'bodyrune' && readCiRuneSlots(t.slice(mention.end)).length > 0;
    if (describesItem && !goesOn && (t[verb.idx - 1] === 'only' || t[verb.idx + 1] === 'only' || CI_DRAWBACK_RE.test(t.slice(mention.end).join(' ')))) sign = 0;
  }
  // "Without life you will die" argues for the stat it negates.
  if ((sign <= 0 && lead === 'without') || (sign < 0 && (/^(?:no|skipping|lack)$/.test(verb ? t[verb.idx] : lead) || verb?.form === 'ing'))) {
    const rest = t.slice(mention.end);
    const doom = rest.findIndex((tok) => /^(?:die|dies|killed|squishy|suffer|struggle|fragile|oneshot|hurt|hurts|painful|miserable|brutal|deadly|lethal|rough)$/.test(tok));
    if (doom >= 0 && rest[doom + 1] !== 'nothing' && !rest.slice(0, doom).some((tok) => CI_NEGATORS.has(tok))) sign = 1;
    if (/\bnot (?:even )?(?:survive|live|last)\b/.test(rest.join(' '))) sign = 1;
  }
  const followUp = scoreCiPronounFollowUp(t, mention, sign);
  // "Put it in your gloves, do not put it in your wand": the second half only speaks about its own slot.
  const namesSlots = followUp && mention.kind === 'bodyrune' && readCiRuneSlots(t.slice(followUp.slotsFrom)).length > 0;
  const keepsOwnSlots = namesSlots && followUp.sign < 0 && sign > 0;
  if (followUp && !keepsOwnSlots) {
    // "If the ring has no life, skip it" asks for life even though "it" is skipped.
    const absent = verb && (verb.cls === 'lack' || t.slice(verb.idx + 1, mention.start).some((tok) => CI_BETWEEN_NEGATORS.has(tok)));
    const flips = absent && isInsideCiCondition(t, mention, verb);
    return { sign: flips ? -followUp.sign : followUp.sign, slotsFrom: namesSlots ? followUp.slotsFrom : undefined };
  }
  // "You run a Life Flask" reports or instructs; a following "Swap it for a mana flask" settles it.
  const saysYouUse = verb?.form === 'bare' && t[verb.idx - 1] === 'you' && !CI_LINK_WORDS.has(t[verb.idx - 2]);
  return { sign, fragment, describesItem: describesItem || saysYouUse };
}

/** "Your minions die quickly. Give them more life." */
function isAboutNamedAllies(t, mention, previous = []) {
  return previous.some((tok) => CI_MINION_WORDS.has(tok)) && /(?:^they|\b(?:give|grant|provide|get) them|\btheir)(?: [a-z\d]+){0,3}$/.test(t.slice(0, mention.start).join(' '));
}

/** Returns 1 when the text tells a CI player to invest in Life or Chaos Resistance, -1 when it only advises against it, else 0. */
function scoreCiAdvice(text, { slotContext = '', nextText = '' } = {}) {
  const sentences = splitCiSentences(ciTokenize(text));
  const texts = [...sentences, ...splitCiSentences(ciTokenize(nextText))].map((sentence) => sentence.tokens);
  let verdict = 0;
  let onlyFragments = true;
  sentences.forEach(({ tokens: t, question }, idx) => {
    const next = sentences[idx + 1]?.tokens || [];
    const mentions = findCiMentions(t);
    for (const mention of mentions) {
      let { sign, slotsFrom, fragment, describesItem } = scoreCiMention(t, mention);
      const isRune = mention.kind === 'bodyrune';
      let placement = { tokens: t, from: slotsFrom ?? mention.end };
      if (question) {
        const answer = scoreCiPronounFollowUp(next, { ...mention, end: 0 }, 0);
        if (answer) sign = answer.sign;
        else if (CI_YES_WORDS.has(next[0]) && next[1] !== 'not') sign = sign || 1;
        else if (CI_NO_WORDS.has(next[0]) || (CI_YES_WORDS.has(next[0]) && next[1] === 'not')) sign = -1;
        else if (/^(?:they|it|those|that)$/.test(next[0] || '') && scoreCiPredicate(next, 1)) sign = scoreCiPredicate(next, 1);
        else if (isRune && readCiRuneSlots([], [next]).length) sign = 1; // "Which slots get Body Runes? Wand, then gloves."
        else if (CI_QUESTION_OPENERS.has(t[0])) sign = 0;
      } else if (mention === mentions[mentions.length - 1] && CI_VERBS.has(next[0]) && isCiPronounObject(next, 1)) {
        // "You still have a Life Flask. Replace it." / 'Guides say "stack life"; ignore it.'
        const answer = scoreCiPronounFollowUp(next, { ...mention, end: 0 }, sign);
        // "Do not put the Body Rune in your wand. Put it in your gloves."
        const movesRune = isRune && answer?.sign > 0 && readCiRuneSlots(next.slice(answer.slotsFrom)).length > 0;
        if (movesRune) placement = { tokens: next, from: answer.slotsFrom };
        if (answer && (sign === 0 || movesRune || (describesItem && answer.sign < 0) || /^(?:ignore|disregard|skip|avoid|forget)$/.test(CI_VERBS.get(next[0]).base))) sign = answer.sign;
      }
      if (sign > 0 && isAboutNamedAllies(t, mention, texts[idx - 1])) sign = 0;
      // "Use Body Runes only in your wand; armour slots give life instead."
      if (sign > 0 && mention.kind === 'life' && [...(texts[idx - 1] || []), ...t.slice(0, mention.start)].includes('bodyrune') &&
        /\b(?:gives?|grants?|adds?|provides?)$/.test(t.slice(0, mention.start).join(' ')) && (t[mention.end] === 'instead' || t[mention.start - 2] === 'would')) sign = 0;
      // "The belt has 110 life and 30% fire resistance; only the resistance helps you."
      if (sign > 0 && describesItem && next[0] === 'only' && !findCiMentions(next).length) sign = 0;
      const context = { previous: texts[idx - 1], following: texts.slice(idx + (placement.tokens === t ? 1 : 2)) };
      if (sign > 0 && isRune && isCasterOnlyBodyRune(t, mention, placement, context, slotContext)) sign = 0;
      if (sign > 0) {
        verdict = 1;
        if (!fragment) onlyFragments = false;
      } else if (sign < 0 && verdict === 0) verdict = -1;
    }
  });
  return { verdict, onlyFragments: verdict === 1 && onlyFragments };
}

// A bullet such as "- Life Flask" takes its meaning from its heading ("Avoid:" or "Priorities:").
function isForbiddenCiLifeProse(text, { slotContext = '' } = {}) {
  const blocks = [];
  let heading = '';
  const lines = String(text || '').split(/\r\n?|\n/).map((line) => line.replace(/\s+/g, ' ').trim());
  const isListItem = (line) => /^(?:[-*+\u2022]|\d{1,2}[.)])\s|^\|/.test(line);
  lines.forEach((clean, idx) => {
    if (!clean) { blocks.push(null); return; }
    const listItem = isListItem(clean);
    // A table row reads like a label: "| Wand | Body Rune |" is "Wand: Body Rune".
    const body = clean.replace(/^(?:[-*+\u2022]|\d{1,2}[.)])\s+/, '').replace(/^\|\s*(.*?)\s*\|?$/, (_m, cells) => cells.replace(/\s*\|\s*/g, ': '));
    const isHeading = /^#{1,6}\s/.test(clean) || /:[*_]*$/.test(clean) || /^\*\*[^*]+\*\*$/.test(clean) ||
      (!listItem && !/[.!?;]$/.test(clean) && isListItem(lines[idx + 1] || ''));
    const prev = blocks[blocks.length - 1];
    if (prev && !listItem && !isHeading && !prev.isHeading && !/[.!?;:]$/.test(prev.text)) prev.text += ` ${body}`;
    else blocks.push({ text: body, isHeading, heading: listItem && !isHeading ? heading : '' });
    if (isHeading) heading = body.replace(/[:*_#\s]+$/, '');
  });
  return blocks.some((block, idx) => {
    if (!block) return false;
    const next = blocks[idx + 1];
    const own = scoreCiAdvice(block.text, { slotContext, nextText: next && !next.isHeading ? next.text : '' });
    if (own.verdict !== 1) return false;
    if (!own.onlyFragments) return true;
    if (block.isHeading && blocks.length > 1) return false;
    if (!block.heading) return true;
    return scoreCiAdvice(`${block.heading}: ${block.text}`, { slotContext }).verdict === 1;
  });
}

function isForbiddenCiLifeClause(clause, { slotContext = '' } = {}) {
  return isForbiddenCiLifeProse(clause, { slotContext });
}

// "Companions have 40% increased maximum Life" is worth its affix: only the player's own Life is wasted.
function isOnlyAlliesLife(text) {
  return text.split(/\s(?:and|&|\/)\s(?=\+)/i).every((stat) => {
    const t = ciTokenize(stat);
    return t.some((tok) => CI_MINION_WORDS.has(tok)) && t.some((tok) => CI_LIFE_WORDS.has(tok)) && !findCiMentions(t).length &&
      !/\byour (?:max(?:imum)? |base )?life\b/.test(t.join(' '));
  });
}

function isForbiddenCiLife(entry, allowHybrid = false, { slotContext = '' } = {}) {
  const text = String(typeof entry === 'object' ? entry?.template || entry?.text || entry?.matchedText || entry?.label || entry?.name || '' : entry || '');
  const { verdict } = scoreCiAdvice(text, { slotContext });
  if (verdict < 0 && typeof entry !== 'object') return false;
  if (isOnlyAlliesLife(text)) return false;
  const resolved = resolveTradeStatFilter(entry);
  if (isLifeCentricTradeStat(entry) || (resolved && isLifeCentricTradeStat(resolved))) return true;
  if (resolved && CI_CHAOS_RES_STAT_IDS.has(resolved.id)) return true;
  if (verdict <= 0) return false;
  // One modifier or line can carry a wasted stat next to a useful one ("+40 ES / +20 Life", "Fire and Chaos Resistance").
  const isHybridStat = !/\b(?:body\s+runes?|jiquani|life\s+flasks?)\b/i.test(text) &&
    (/\b(?:energy shield|es)\b/i.test(text) || (!/\blife\b/i.test(text) && /\b(?:fire|cold|lightning|elemental|ele|all)\b/i.test(text)));
  return !(allowHybrid && isHybridStat);
}

const CI_CHAOS_RES_STAT_IDS = new Set(['explicit.stat_2923486259', 'pseudo.pseudo_total_chaos_resistance']);

function filterCiShoppingPlan(plan) {
  if (!plan || typeof plan !== 'object') return plan;
  let removed = false;
  const safeProse = (value) => !isForbiddenCiLifeProse(value);
  // Passive entries are node names or short instructions ("Refund the life nodes"), so they are read as advice.
  const safeNode = (value) => (value && typeof value === 'object' ? !isForbiddenCiLife(value) : safeProse(value));
  for (const option of Object.values(plan.shoppingOptions || {})) {
    if (option && typeof option === 'object') {
      if (typeof option.title === 'string' && !safeProse(option.title)) {
        option.title = 'Energy Shield Upgrade Option';
        removed = true;
      }
      if (typeof option.why === 'string' && !safeProse(option.why)) {
        option.why = 'Prioritize Energy Shield, resistances, and functional damage for Chaos Inoculation.';
        removed = true;
      }
      if (typeof option.description === 'string' && !safeProse(option.description)) {
        option.description = 'Prioritize Energy Shield, resistances, and functional damage for Chaos Inoculation.';
        removed = true;
      }
      if (typeof option.extraNeeded === 'string' && !safeProse(option.extraNeeded)) {
        option.extraNeeded = 'Save up for a CI-compatible Energy Shield or damage upgrade.';
        removed = true;
      }
    }
    if (!Array.isArray(option?.items)) continue;
    option.items = option.items.filter((item) => {
      if (!item || typeof item !== 'object') return false;
      const hadAnyTarget = [item.targetStats, item.targetMods, item.tradeStatFilters].some((entries) => Array.isArray(entries) && entries.length);
      // Scope Wand/Staff Body Rune exemption strictly to slot/baseType/tradeCategory (NEVER descriptive item.title like "Helmet for a Wand build"!).
      const itemSlotCtx = `${item.slot || ''} ${item.baseType || ''} ${item.tradeCategory || ''}`;
      for (const field of ['targetStats', 'tradeStatFilters', 'targetMods']) {
        if (Array.isArray(item[field])) {
          item[field] = item[field].reduce((kept, value) => {
            if (isForbiddenCiLife(value, true, { slotContext: itemSlotCtx })) {
              removed = true;
              if (value && typeof value === 'object' && value.required === true) {
                kept.push({ ...value, ciIncompatible: true });
              }
            } else {
              kept.push(value);
            }
            return kept;
          }, []);
        }
      }
      if (/\bflasks?\.life\b/i.test(String(item.tradeCategory || '')) || /\blife\s+flasks?\b/i.test(`${item.slot || ''} ${item.baseType || ''} ${item.uniqueName || ''}`) ||
        (/\blife\s+flasks?\b/i.test(String(item.title || '')) && !safeProse(item.title))) {
        removed = true;
        return false;
      }
      const uniqueOrSlotBad = [item.slot, item.uniqueName, item.baseType].some((value) => value && isForbiddenCiLife(value, false, { slotContext: itemSlotCtx }));
      const allStatsRemoved = hadAnyTarget && ![item.targetStats, item.targetMods, item.tradeStatFilters].some((entries) => Array.isArray(entries) && entries.length);
      if (uniqueOrSlotBad || (!isUniqueItemCard(item) && allStatsRemoved)) {
        removed = true;
        return false;
      }
      if (typeof item.title === 'string' && isForbiddenCiLifeProse(item.title, { slotContext: itemSlotCtx })) {
        item.title = `${String(item.slot || 'Energy Shield').trim().slice(0, 40)} Upgrade (CI-Safe)`;
        removed = true;
      }
      if (typeof item.why === 'string' && isForbiddenCiLifeProse(item.why, { slotContext: itemSlotCtx })) {
        item.why = 'Prioritize Energy Shield, resistances, and functional damage for Chaos Inoculation.';
        removed = true;
      }
      return true;
    });
  }
  for (const [field, coreKeys] of [['easyCrafts', ['action']], ['skillAndSupportUpgrades', ['skill', 'change']]]) {
    if (Array.isArray(plan[field])) {
      const kept = [];
      for (const row of plan[field]) {
        if (!row || typeof row !== 'object') continue;
        const rowSlotCtx = String(row.slot || '');
        // A "Life Flask" row is only useful when it says to replace or drop the flask.
        const subject = /\blife\s+flasks?\b/i.test(rowSlotCtx) ? 'Life Flask: ' : '';
        if (coreKeys.some((key) => isForbiddenCiLifeProse(`${subject}${row[key] || ''}`, { slotContext: rowSlotCtx }))) {
          removed = true;
          continue;
        }
        if (typeof row.why === 'string' && isForbiddenCiLifeProse(row.why, { slotContext: rowSlotCtx })) {
          kept.push({ ...row, why: 'Prioritize Energy Shield, resistances, and functional damage for Chaos Inoculation.' });
          removed = true;
        } else {
          kept.push(row);
        }
      }
      plan[field] = kept;
    }
  }
  if (plan.passiveAndAnoint) {
    if (Array.isArray(plan.passiveAndAnoint.nextNodes)) {
      const keptNodes = plan.passiveAndAnoint.nextNodes.filter(safeNode);
      if (keptNodes.length !== plan.passiveAndAnoint.nextNodes.length) removed = true;
      plan.passiveAndAnoint.nextNodes = keptNodes;
    }
    if (!safeNode(plan.passiveAndAnoint.bestAnoint)) { plan.passiveAndAnoint.bestAnoint = ''; removed = true; }
    if (!safeProse(plan.passiveAndAnoint.why)) { plan.passiveAndAnoint.why = 'Evaluate remaining passives using Energy Shield and actual damage.'; removed = true; }
  }
  if (typeof plan.buffsAndTattoos === 'string') {
    const parts = plan.buffsAndTattoos.split(/\r?\n|;/);
    let heading = '';
    const keptParts = parts.filter((part) => {
      if (/:\s*$/.test(part)) heading = part;
      return safeProse(/^\s*(?:[-*+\u2022]|\d{1,2}[.)])\s/.test(part) ? `${heading}\n${part}` : part);
    });
    if (keptParts.length !== parts.length) removed = true;
    let joined = keptParts.join('\n');
    if (joined && !safeProse(joined)) {
      removed = true;
      joined = 'Focus on Energy Shield, elemental resistances, and Spirit runes/tattoos for Chaos Inoculation.';
    }
    plan.buffsAndTattoos = joined;
  }
  if (!safeProse(plan.summary)) {
    plan.summary = 'Prioritize Energy Shield, functional damage, and resistances on this Chaos Inoculation character.';
    removed = true;
  }
  const hasCiCompatibleItem = (opt) => Array.isArray(opt?.items) && opt.items.length > 0 && opt.items.every((item) => ![item?.targetStats, item?.targetMods, item?.tradeStatFilters].some((entries) => Array.isArray(entries) && entries.some((entry) => entry?.ciIncompatible)));
  const prevRec = plan.recommendedOption;
  if (!hasCiCompatibleItem(plan.shoppingOptions?.[plan.recommendedOption])) {
    const fallbackKey = ['A', 'B', 'C', 'D'].find((key) => hasCiCompatibleItem(plan.shoppingOptions?.[key])) || null;
    if (fallbackKey) {
      plan.recommendedOption = fallbackKey;
      plan.noEligibleRecommendation = false;
      if (prevRec !== fallbackKey || !safeProse(plan.recommendedReason)) {
        const fbOpt = plan.shoppingOptions?.[fallbackKey];
        plan.recommendedReason = (fbOpt?.why && safeProse(fbOpt.why))
          ? fbOpt.why
          : `Selected Option ${fallbackKey} as the top CI-compatible upgrade option.`;
      }
    } else if (removed || Object.values(plan.shoppingOptions || {}).some((opt) => Array.isArray(opt?.items) && opt.items.length > 0)) {
      plan.recommendedOption = null;
      plan.noEligibleRecommendation = true;
      plan.recommendedReason = 'No CI-compatible upgrade option remained after removing Life and Chaos Resistance recommendations.';
    }
  } else if (typeof plan.recommendedReason === 'string' && !safeProse(plan.recommendedReason)) {
    plan.recommendedReason = 'Prioritize Energy Shield, resistances, and functional damage for Chaos Inoculation.';
    removed = true;
  }
  if (removed) {
    plan.ciFilterNotice = 'Life and Chaos Resistance recommendations were removed because this character uses Chaos Inoculation (Maximum Life is locked to 1 and Chaos damage is ignored).';
  }
  return plan;
}

module.exports = {
  filterCiShoppingPlan,
  isForbiddenCiLife,
  isForbiddenCiLifeClause,
  isForbiddenCiLifeProse,
};

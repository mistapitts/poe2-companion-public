'use strict';
const { anoints: itemAnoints, bundledNotable } = require('./coach-anoints');
const { UNCOUNTED_PASSIVE_NODES, inferFlaskType, hasThirdWeaponSet, coachWeaponSet, coachActiveWeaponSet, savedMainActiveSkillName } = require('./pob-parser');
const { coachItemModLines } = require('./coach-action-verifier');

// Read-only projections. A current question may identify a saved label but
// never supplies a file name; only the caller's canonical saved labels leave this module.
const array = v => Array.isArray(v) ? v : [];
const record = v => !!v && typeof v === 'object' && !Array.isArray(v);
const clean = (v, n = 100) => typeof v === 'string'
  ? v.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim().slice(0, n) : '';
const safeLabel = v => typeof v === 'string' && !/[\u0000-\u001f\u007f-\u009f\\]/.test(v) &&
  v.length <= 100 && !/^[a-z]:|^(?:file:|[~/])|\/$|\S\/|\/\S|%2f|%5c|<\/?[a-z!?]/i.test(v.trim()) &&
  !/(?:^|\/)\s*\.{1,2}\s*(?:\/|$)/.test(v) ? v.trim() : '';
const words = v => v.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
const buildWords=value=>value.match(/[\p{L}\p{N}]+|[\[\]]/gu) || [];
const literalLabel=value=>value.normalize('NFKC').toLowerCase().replace(/[^\S\u0000]+/g,' ').trim();
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const sorted = v => [...new Set(v)].sort(compare);
const quote = v => clean(v, 150).replace(/[<>\u202a-\u202e\u2066-\u2069]/g, '').replace(/(?:\b[a-z]+:\/\/|\b[A-Z]:[\\/])\S+/gi, '[omitted]');
const nameOf = v => quote(typeof v === 'string' ? v : v?.name || v?.label);
const norm = v => words(clean(v)).join(' ');

function normalizeSavedBuildKey(name) {
  const label = safeLabel(name);
  return label && words(label).length && buildWords(literalLabel(label)).join(' ') || '';
}

// Middle dots, semicolons and pipes can be part of an app-owned saved name, rather than
// list metadata. Keep their position when disambiguating otherwise matching names.
function normalizeCoachSavedIdentity(name) {
  const label=safeLabel(name);
  return label && (literalLabel(label).match(/[\p{L}\p{N}]+|[·;|\[\]]/gu) || []).join(' ');
}

function savedBuildReferences(question) {
  const excluded=[];
  if (typeof question!=='string' || question.length>16000) return {text:'',excluded};
  const masked=question.normalize('NFKC').trim().replace(/[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f]/g,' ')
    .replace(KEEP_ON_DEVICE,'$1local')
    .replace(/(?:\b[a-z]+:\/\/|\b[a-z]:[\\/]|(?:^|\s)[~/]|(?:^|\s)\.\.?[\\/])\S+(?:[ ]+[\\/]\S+)?|\S+(?:[\\/]|%2f|%5c)\S+/gi,'\u0000')
    .replace(/[^\s/\\]+\.(?:xml|json|build|txt|pob)\b/gi,'\u0000');
  // Separate decisions before testing them. A negation may follow the name,
  // and names in a refusal veto earlier mentions in the same turn.
  const redact=clause=>{
    excluded.push(clause.trim());
    return '\u0000';
  };
  // Preserve delimiters inside a label such as "[Storm]" unless they enclose a decision.
  const scoped=masked.replace(/\([^()\r\n]*\)|\[[^[\]\r\n]*\]|\{[^{}\r\n]*\}/g,
    part=>refusedSaveClause(part) ? redact(part.slice(1,-1)) : part);
  const pieces=scoped.split(/((?<!\bvs)\.|[!?;\r\n—–]|--|\b(?:but|and|then)\b\s+|,\s*(?=(?:not\b|(?:do|does|did|must|should|may|can)\s+not\b|don['’]?t|never|stop|refuse|forbid|block|avoid|won['’]?t|can(?:not|['’]?t)|i\b|we\b|ignore|skip|omit|exclude|leave|keep|compare|review|explain|show|use|check)\b)|[ \t](?=(?:without(?!\s+(?:(?:my|our)\s+)?consent\b)|except|rather\s+than|instead\s+of|ignoring|skipping|omitting|excluding)\b))/i);
  // Stop scanning an explanation at the sentence boundary, not the first
  // coordinated noun ("explain why Life and Mana dropped"). Retain any
  // independent privacy instructions in that sentence.
  let explanation=false;
  for (let i=2;i<pieces.length;i+=2) {
    const join=pieces[i-1], clause=pieces[i];
    if (/[.!?;\r\n]/.test(join) || /^(?:please\s+)?compare\b/i.test(clause)) explanation=false;
    const startsExplanation=/\b(?:and|then)\b/i.test(join) &&
      /^(?:please\s+)?(?:explain|tell|show|check|help|describe|say|fix|solve|diagnose)\b/i.test(clause);
    if (startsExplanation) {
      explanation=true;
      if (!pieces[i-2].trim() && /\band\b/i.test(pieces[i-3])) pieces[i-3]='';
    }
    const privacy=SAVE_PRIVACY.test(clause) || SAVE_QUANTIFIER.test(clause) ||
      sharingRefused(clause) && (!startsExplanation || SAVE_PERMISSION.test(clause) || SAVE_OBJECT.test(clause));
    if (explanation && !privacy) {
      pieces[i-1]=pieces[i]='';
    } else if (/\band\b/i.test(join) && sharingRefused(pieces[i-2]) && clause.search(SAVE_ACTION)===0) {
      // One negative can govern several verbs ("do not read and upload").
      pieces[i-2]+=join+clause;
      pieces[i-1]=pieces[i]='';
    }
  }
  // In a compound subject the predicate can come after the last name.
  // Do not split "keep Flame and Ice private" before the privacy decision.
  for (let i=pieces.length-1;i>=2;i-=2) {
    if (!/\band\b/i.test(pieces[i-1])) continue;
    const joined=pieces[i-2]+pieces[i-1]+pieces[i];
    if (!refusedSaveClause(pieces[i]) && !(/\b(?:keep|leave)\b/i.test(pieces[i-2]) && SAVE_PRIVACY.test(joined))) continue;
    if (/\b(?:compare|explain|show|review|use|load|open|check|versus|vs)\b/i.test(pieces[i-2]) ||
        /^\s*(?:please\s+)?(?:keep|leave|do|don['’]t|never|skip|omit|ignore|exclude|avoid)\b/i.test(pieces[i])) continue;
    pieces[i-2]=joined;
    pieces[i-1]=pieces[i]='';
  }
  let list=false;
  for (let i=0;i<pieces.length;i+=2) {
    const clause=pieces[i];
    // A conjunction can also continue a refused list ("don't send A and B").
    const continuation=list && /\band\b/i.test(pieces[i-1]) &&
      !/\b(?:compare|explain|show|review|use|check|load|open|tell|why|how|what)\b/i.test(clause);
    list=continuation || refusedSaveClause(clause);
    if (list && clause.trim()) pieces[i]=redact(clause);
  }
  return {text:pieces.join(''),excluded};
}

const SAVE_PRIVACY=/\b(?:stop(?=\s+(?:sharing|sending|uploading|including|attaching|using|reading|looking|accessing|comparing)\b)|private|confidential|off[-\s]?limits|forbid|prohibit|refuse|decline|avoid|refrain|block(?=\s+(?:sharing|sending|reading|loading|access|any|all|the|my|our|saved)\b)|prevent|exclud(?:e|ing)|omit(?:ting)?|skip(?:ping)?|ignor(?:es?|ing)|without|except|rather\s+than|instead\s+of)\b|\bkeep\b.{0,50}\b(?:local|offline|out|away|secret|hidden|to\s+yourself)\b|\b(?:stays?|remains?)\s+(?:local|offline)\b|\bleave\b.{0,40}\b(?:out|alone|off|local|offline)\b/i;
const SAVE_WITHDRAWAL=/\b(?:withdraw(?:ing|n)?|withh(?:old(?:ing)?|eld)|revok(?:ed?|ing)|rescind(?:ing|ed)?|retract(?:ing|ed)?|deny|cancel(?:l?ing|l?ed)?|pull(?:ing|ed)?(?=\s+(?:(?:back|my|our|any|all)\s+)*(?:consent|permission|approval|authori[sz]ation)\b))\b/i;
const SAVE_PERMISSION=/\b(?:consent|permission|approval|authori[sz]ation)\b/i;
const SAVE_ACTION=/\b(?:shar(?:e|ing|ed)|send(?:ing)?|sent|upload(?:ing|ed)?|includ(?:e|ing|ed)|attach(?:ing|ed)?|us(?:e|ing|ed)|read(?:ing)?|look(?:ing)?\s*up|access(?:ing|ed)?|transmit(?:ting|ted)?|disclos(?:e|ing|ed)|export(?:ing|ed)?|leav(?:e|ing)|pull(?:ing)?|compar(?:e|ing))\b/i;
const SAVE_OBJECT=/\b(?:builds?|characters?|chars?|saves?|snapshots?|profiles?)\b/i;
function sharingRefused(clause) {
  const denied=SAVE_WITHDRAWAL.test(clause) || SAVE_NEGATIVE.test(clause) ||
    /\b(?:stop|refuse|forbid|block(?!\s+(?:chance|duration|rate|cap|recovery|with|against|vs|versus|to)\b)|exclude|omit|skip|avoid|no\s+consent|without\s+(?:(?:my|our)\s+)?consent)\b/i.test(clause);
  return denied && (SAVE_PERMISSION.test(clause) || SAVE_ACTION.test(clause));
}
const SAVE_NEGATIVE=/\b(?:not(?!\s+only\b)|cannot|(?:can|won|mustn|shouldn|don|doesn|didn|wouldn|couldn|shan|isn|aren|wasn|weren)['’]t|dont|cant|wont|shouldnt|mustnt|never|no\s+(?:(?:other|more)\s+)?saved)\b/i;
const SAVE_QUANTIFIER=/^\s*(?:no|zero|none\s+of\s+(?:my|our|the))\s+(?:saved\s+)?(?:builds?|characters?|saves?|backups?|snapshots?)\b/i;
function refusedSaveClause(clause) {
  if (SAVE_QUANTIFIER.test(clause.replace(/^[([]/,''))) return true;
  if (SAVE_PRIVACY.test(clause) || sharingRefused(clause)) return true;
  // Exempt only a negation attached to performance, leaving any independent
  // instruction about a save in the same clause in force.
  const decision=clause
    .replace(/\b(?:not|cannot|(?:can|isn|aren|doesn|don|didn|won|couldn|wouldn)['’]t)\s+(?=(?:(?:my|our|this|the)\s+(?:current\s+)?(?:build|character|setup)\s+)?(?:match\b|(?:do|deal|have|offer|get|make|reach|hit|survive|scale|perform|cause|provide|output)\w*\b[^.!?;]{0,90}\b(?:as|compared|enough|like|than)\b))/gi,' ')
    .replace(/\b(?:isn|aren|wasn|weren)['’]t\s+(?=[^.!?;]{0,80}\bas\s+(?:much|many|little|few)\b[^.!?;]{0,80}\bas\b)/gi,' ');
  return SAVE_NEGATIVE.test(decision);
}

const SAVE_CATEGORY=/\b(?:(?:saved|archived|backup|snapshot)\s+(?:builds?|characters?|saves?)|saves?|backups?|snapshots?)\b/i;
const OTHER_SAVES=/\bother\s+(?:(?:saved|stored|local)\s+)?(?:builds?|characters?|chars?|saves?|profiles?|snapshots?|ones?)\b/i;
// Stop before a name. In particular, "saved build data" is a category, while
// "saved build called Data" is a specific label.
const GENERIC_SAVE_TAIL=/^(?:again|anywhere|ever|profiles?|data|metadata|info|information|details?|files?|exports?|gear|items?|stats?|skills?|trees?|passives?|snapshots?|diffs?|comparisons?|summar(?:y|ies)|context|entries|records?|notes?|with|to|for|at|in|on|from|by|via|under|is|are|was|were|must|should|can|may|shall|will|please|strictly|being|shared|sent|loaded|accessed|read|local|offline|out|alone|off)\b/i;
const NAMED_SAVE=/\b(?:saved|backup|snapshot|archived?|previous|older|old|(?:other|another)(?=\s+(?:builds?|characters?|saves?)\b))\s+(?:(?:builds?|characters?|saves?)(?:\s*[:—–-]\s*|\s+))?(?:(?:called|named|titled|labelled|labeled)\s+)?(?!builds?\b|characters?\b|saves?\b|to\b|with\b|against\b|and\b|or\b|vs\b|versus\b)["'‘“\[]?[\p{L}\p{N}]|\b(?:build|character|save)\s+(?:called|named)\s+["'‘“\[]?[\p{L}\p{N}]/iu;
const SAVE_TRANSMISSION=/\b(?:to|with)\s+(?:the\s+)?(?:ai|provider|model|gemini|claude|openai)\b/i;
const SAVE_REFERENCE=/\b(?:this|comparison|diff|anything|it|them|that|those|both|either)\b/i;
// Resolve the object independently of the tense, order and modifiers of the
// refusal. Before catalog access a named object can still be excluded locally.
function refusesBuildData(part,savedBuildNames) {
  if (!sharingRefused(part)) return false;
  // General data can include every snapshot. Keep the object adjacent to the
  // transfer verb so "my other builds" and named exceptions remain selective.
  const data=String.raw`(?:(?:any|all)\s+(?:of\s+)?)?(?:(?:my|our|the|any|all)\s+)?(?:(?:local|personal|saved|build|character)\s+)*(?:data|info(?:rmation)?|details?|files?|saves|builds|characters|(?:save|build|character)(?=\s*(?:$|[.,;!)?])|\s+(?:off|outside|from|to|with|leave|leaving|online|publicly|anywhere)\b))\b`;
  const transfer=String.raw`(?:send(?:ing)?|shar(?:e|ing)|upload(?:ing)?|transmit(?:ting)?|disclos(?:e|ing)|export(?:ing)?|includ(?:e|ing)|attach(?:ing)?|leav(?:e|ing))`;
  if (new RegExp('\\b'+transfer+'\\s+'+data+'(?!\\s+(?:called|named|titled|labelled|labeled)\\b)','i').test(part) ||
      new RegExp('\\b'+data+'\\s+(?:to\\s+)?leav(?:e|ing)\\b','i').test(part)) return true;
  const rest=part.replace(new RegExp(OTHER_SAVES,'gi'),' ');
  if (!SAVE_OBJECT.test(rest)) {
    if (OTHER_SAVES.test(part) || !SAVE_PERMISSION.test(part)) return false;
    // A consent withdrawal may itself name the excluded character.
    const action=SAVE_ACTION.exec(rest);
    const target=action && rest.slice(action.index+action[0].length).trim();
    if (target && /^["'‘“\[]?[\p{L}\p{N}]/u.test(target) &&
        !/^(?:any|all|my|our|this|that|it|those|them|anything|everything|saved)\b/i.test(target) &&
        !GENERIC_SAVE_TAIL.test(target)) return false;
    return true;
  }
  for (const object of rest.matchAll(new RegExp(SAVE_OBJECT,'gi'))) {
    const before=rest.slice(0,object.index);
    const after=rest.slice(object.index+object[0].length).trimStart();
    // A label may precede the category ("my saved Flame build").
    const preceding=/\b(?:saved|stored|local)\s+([^,;.!?]+?)\s+$/i.exec(before)?.[1] ||
      /\b(?:my|our|the|your)\s+(?!(?:saved|stored|local|other|any|all|these|those)\b)([\p{L}\p{N}_-]+)\s+$/iu.exec(before)?.[1];
    const quantified=/\b(?:all|any|none)\s+(?:of\s+)?(?:(?:my|our|your|the|these|those)\s+)?(?:(?:saved|stored|local)\s+)?$/i.test(before);
    if (quantified && !/^(?:called|named|titled|labelled|labeled)\b/i.test(after)) return true;
    const following=/^(?:(?:called|named|titled|labelled|labeled)\s+|[:—–-]\s*)?["'‘“\[]?[\p{L}\p{N}]/iu.test(after) &&
      !GENERIC_SAVE_TAIL.test(after) && !SAVE_NEGATIVE.test(after.split(/\s+/,1)[0]) && !SAVE_ACTION.test(after.split(/\s+/,1)[0]) &&
      !/^(?:or|and|without|unless|anymore|ever|again|outside|online|publicly|under|should|must|right|now|today|whatsoever)\b/i.test(after);
    if (!preceding && !following) return true;
    if (Array.isArray(savedBuildNames) &&
        !matchSavedBuildNames(preceding || after.replace(SAVE_TRANSMISSION,' '),savedBuildNames,true).length) return true;
  }
  return false;
}
// A save-only restriction still allows advice on the active build. A veto on
// sending the player's data must stop the entire turn before context is collected.
const LOCAL_DEVICE=String.raw`(?:this|my|our|the)\s+(?:pc|computer|machine|device)\b`;
const LOCAL_DESTINATION=String.raw`(?:local(?:ly)?\b|offline\b|on\s+`+LOCAL_DEVICE+')';
// Treat the device as a destination. Its "this" is not a reference to the entire comparison.
const KEEP_ON_DEVICE=new RegExp(String.raw`(\b(?:keep|leave)\s+[^.!?;\r\n]{1,160}?\s+)on\s+`+LOCAL_DEVICE,'gi');
const PERSONAL_DATA=String.raw`(?:(?:any|all)\s+(?:of\s+)?)?(?:(?:my|our|the)\s+)?(?:(?:personal|character|build)\s+)?(?:data|info(?:rmation)?|details?|everything|anything)\b`;
const KEEP_SAVES_LOCAL=new RegExp(String.raw`\bkeep\s+(?:(?:any|all|of|my|our|the|saved)\s+)*(?:saves?|builds?|characters?|snapshots?)(?:\s+data)?\s+`+LOCAL_DESTINATION,'i');
const DENIED_TRANSFER=String.raw`\b(?:not|don['’]?t|never|stop|avoid|cannot|can['’]?t|mustn['’]?t|shouldn['’]?t)\s+(?:ever\s+)?(?:send(?:ing)?|shar(?:e|ing)|upload(?:ing)?|transmit(?:ting)?|export(?:ing)?|disclos(?:e|ing))\s+`;
const ACTIVE_BUILD=String.raw`(?:my|our|this|the)\s+(?:(?:current|active|personal)\s+)?(?:build|character)\b`;
// "My build" can stand alone or precede a destination. Leave a named
// exclusion such as "my build Flame" to the saved-name filter.
const TRANSFER_SUBJECT=String.raw`(?:my|our|this|the)\s+(?:current|active|personal)\s+(?:build|character)\b`+
  '|'+ACTIVE_BUILD+String.raw`(?=\s*(?:$|[.!?,;:]|\b(?:to|with|off|outside|externally|online|anywhere|ever|please|and|or|but)\b))`;
const NO_DATA_TRANSFER=new RegExp(DENIED_TRANSFER+'(?:'+PERSONAL_DATA+'|'+TRANSFER_SUBJECT+')','i');
const PRIVATE_SUBJECT='(?:'+PERSONAL_DATA+'|'+ACTIVE_BUILD+')';
const KEEP_DATA_LOCAL=new RegExp(String.raw`\bkeep\s+`+PRIVATE_SUBJECT+String.raw`\s+`+LOCAL_DESTINATION,'i');
const MUST_STAY=new RegExp(String.raw`\b`+PRIVATE_SUBJECT+String.raw`\s+(?:(?:should|must|shall|will|has to|needs to)\s+)?(?:stays?|remains?|be kept)\s+`+LOCAL_DESTINATION,'i');
const NO_EXIT=new RegExp(String.raw`\b(?:(?:nothing|(?:no|none of)\s+`+PRIVATE_SUBJECT+String.raw`)\s+(?:(?:should|must|shall|will|can|may)\s+)?|`+
  PRIVATE_SUBJECT+String.raw`\s+(?:(?:should|must|shall|will|can|may)\s+(?:not|never)|cannot|(?:shouldn|mustn|won|can)['’]?t|never)\s+)(?:leave\s+`+LOCAL_DEVICE+String.raw`|be\s+(?:sent|shared|uploaded|transmitted|exported)\b)`,'i');
function refusesOffPcData(question) {
  const text=String(question || '').normalize('NFKC');
  return KEEP_DATA_LOCAL.test(text) || NO_DATA_TRANSFER.test(text) || MUST_STAY.test(text) || NO_EXIT.test(text);
}

function refusesAllSavedBuilds(question,savedBuildNames) {
  if (refusesOffPcData(question) || KEEP_SAVES_LOCAL.test(question)) return true;
  const {text,excluded}=savedBuildReferences(question);
  return excluded.some(part=>{
    if (refusesBuildData(part,savedBuildNames)) return true;
    // Remove only the "other builds" object before checking for a wider refusal.
    if (OTHER_SAVES.test(part)) {
      const rest=part.replace(new RegExp(OTHER_SAVES,'gi'),' ');
      if (SAVE_REFERENCE.test(rest) || SAVE_CATEGORY.test(rest)) return true;
      return false;
    } else {
      if (/\b(?:(?:the|my|our|any|that|this)\s+saved\s+ones?|(?:that|this)\s+one)\b/i.test(part)) return true;
      const reference=SAVE_REFERENCE.test(part) || SAVE_TRANSMISSION.test(part);
      const privacy=/\b(?:with\s+the\s+ai|to\s+the\s+ai|to\s+(?:the\s+)?(?:provider|model|gemini|claude|openai)|private|local|offline|confidential)\b/i.test(part);
      // Before catalog access, defer an explicitly named exception. Once the
      // catalog is known, an unresolved exclusion protects the whole comparison.
      if (Array.isArray(savedBuildNames)) {
        if ((reference || privacy || SAVE_CATEGORY.test(part)) && !matchSavedBuildNames(part.replace(SAVE_TRANSMISSION,' '),savedBuildNames,true).length) return true;
      } else if (!NAMED_SAVE.test(part) && (reference || privacy &&
          !/\b(?:keep|leave)\s+(?!(?:the|my|our|all|any|results?|data)\b)[\p{L}\p{N}][^.!?;]*\s+(?:private|local|offline|confidential)\b/iu.test(part))) return true;
      if (SAVE_QUANTIFIER.test(part) && !NAMED_SAVE.test(part)) return true;
    }
    for (const category of part.matchAll(new RegExp(SAVE_CATEGORY,'gi'))) {
      const tail=part.slice(category.index+category[0].length).trimStart();
      const first=tail.split(/\s+/,1)[0];
      if (!/^["'‘“\[]?[\p{L}\p{N}]/u.test(tail) || GENERIC_SAVE_TAIL.test(tail) ||
          SAVE_NEGATIVE.test(first) || SAVE_PRIVACY.test(first)) return true;
    }
    return false;
  });
}

function coachComparisonName(value) {
  return typeof value==='string'?value.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+|[\[\]]|\u0000/gu)?.join(' ') || '' : '';
}

const CONTENT_TYPE=String.raw`\b(?:mapping|bossing|bosses|maps|campaign|endgame|pinnacle|ubers?|leveling|clear|clearing|single[- ]target|aoe|delirium|breach|ritual|expedition|sim(?:ulacrum)?|trials?|sanctum|ultimatum|atlas|dps|damage|survivability|defenses?|ehp|tankiness|resistances?|res|life|mana|es|energy\s+shield|speed|mobility|stats?|utility|value|budget|cost|upgrading|upgrades?)\b`;
const CONTENT_MATCHUP=new RegExp(String.raw`\bfor\s+`+CONTENT_TYPE+String.raw`(?:\s+(?:vs\.?|versus|and|or|/)\s+`+CONTENT_TYPE+')*','gi');
// Work on an offset-preserving mask. Resolve overlapping catalog entries
// before interpreting words inside a label as separators or qualifiers.
function maskSavedLabels(text,savedBuildNames) {
  let masked=text.replace(LABEL_QUOTES,quoted=>'_'.repeat(quoted.length));
  if (savedBuildNames?.length) matchSavedBuildNames(text,savedBuildNames,false,(label,start,end)=>{
    if (/\s/.test(label) && literalLabel(label)===text.slice(start,end))
      masked=masked.slice(0,start)+'_'.repeat(end-start)+masked.slice(end);
  });
  return masked;
}

function comparisonText(text,savedBuildNames) {
  const source=literalLabel(text.replace(/[\r\n]/g,'\u0000'));
  const modifier=String.raw`(?:,\s*|\s+)(?:especially|particularly|specifically|mainly|mostly|focusing on|focused on|looking at|checking|regarding|about|in terms of)\b[^.!?;\u0000]*`;
  const trailing=String.raw`\s+(?:side\s+by\s+side|head\s+to\s+head|directly|overall|together)(?=\s*(?:[.!?:;\u0000]|$))`;
  const prose=new RegExp(modifier+'|'+trailing+'|'+CONTENT_MATCHUP.source+'|'+String.raw`\b(?:please|thanks|thank\s+you|thx|pls)\b`,'giu');
  let result='', offset=0;
  for (const part of maskSavedLabels(source,savedBuildNames).matchAll(prose)) {
    result+=source.slice(offset,part.index)+' ';
    offset=part.index+part[0].length;
  }
  return (result+source.slice(offset)).replace(/[ \t]+/g,' ').trim();
}

function withoutCombatMatchup(text) {
  return text.replace(/\b(?:vs\.?|versus)\s+(?:the\s+)?(?:boss(?:es|ing)?|mapping|maps?|clear(?:ing)?|single[-\s]+target|pinnacle(?:\s+bosses?)?|ubers?|rares?|mobs?|packs?|campaign|endgame|es|energy\s+shield|life|armou?r|evasion|monsters?|enemies|trash|targets?|content|waves?|breaches?)\b/gi,' ');
}

const isSaveExclusion=part=>sharingRefused(part) || /\b(?:saved|saves?|builds?|characters?|look\s+(?:at|up)|pull|bring\s+up|refer\s+to|access|send|share|upload|transmit|pass|give|forward|load|open|read|use|compare|attach|include|check|review|inspect|fetch|show|mention|touch|expose|grab|quote|copy|reference|search|scan|query)\b/i.test(part);

const SAVE_QUALIFIER=/\b(?:saved|previous|older|old|earlier|prior|backup|snapshot|archived?|other|another|(?:builds?|characters?|saves?)\s+(?:called|named))\b/i;
const DIRECT_COMPARISON=/\b(?:compar(?:e[sd]?|ing|isons?)|vs|versus|diff(?:s|er(?:s|ed|ing|ences?)?)?|switch\s+back\s+to|revert\s+to)\b/i;
const PARALLEL_COMPARISON=/\bas\s+(?:much|many|little|few)\b[^.!?;\r\n]*?\bas\b/i;

// Separate the subject from the target before resolving names. A connector
// introducing a qualified save outranks one inside the subject ("Spark with
// Orb of Storms against my saved build"). A name can occur on both sides.
function savedComparisonParts(text) {
  const parts=[];
  for (const clause of text.matchAll(/(?:\bvs\.|[^.!?;\r\n\u0000])+/gi)) {
    const value=clause[0];
    const between=/\bdifferences?\s+between\s+/i.exec(value);
    const compare=between || /\bcompar(?:e[sd]?|ing)\s+/i.exec(value);
    const left=compare ? value.slice(compare.index+compare[0].length) : value;
    const start=clause.index+value.length-left.length;
    const separator=between ? /\band\b/gi : compare ? /\b(?:to|with|against|vs|versus|from|than|(?<=\bcurrent\s(?:build|character)\s)and|and(?=\s+(?:(?:the|my|our|a|an|that|this)\s+)?(?:build|character|save)\b))\b\.?/gi : /\b(?:vs|versus|against|match)\b\.?/gi;
    const connectors=[...left.matchAll(separator)];
    const qualified=connectors.find(hit=>{
      const tail=left.slice(hit.index+hit[0].length,hit.index+80).replace(/^\s*(?:(?:my|our|the|a|an|this|that)\s+)?/i,'');
      return tail.search(SAVE_QUALIFIER)===0;
    });
    const split=qualified || connectors[0] || PARALLEL_COMPARISON.exec(left);
    const subject=left.slice(0,split?.index);
    const possessive=/\b(?:my|our|this|current|equipped|active|live)\b/i.exec(subject);
    const current=(possessive || compare && GAME_COMPARISON.test(value) && !metricPair(value)) && !SAVE_QUALIFIER.test(subject);
    const right=split ? split.index+split[0].length : left.length;
    const localTarget=/^\s*(?:my|our|this|current|equipped|active|live)\b/i.test(left.slice(right));
    const target=qualified || split && !localTarget && (current || compare && /^\s*(?:my|our|this)\b/i.test(left));
    parts.push({clauseStart:clause.index,start,end:start+left.length,
      intent:DIRECT_COMPARISON.test(value) || EXPLICIT_SAVE.test(value) || PARALLEL_COMPARISON.test(value) ||
        /\b(?:match|against|different\s+from|(?:better|worse)\s+than|chang(?:e[sd]?|ing)\s+(?:from|since|between))\b/i.test(value),
      subjectStart:current && (split || /\bcurrent\b/i.test(subject)) ? start : Infinity,
      subjectEnd:start+(split?.index ?? left.length),
      targetStart:target ? start+right : Infinity});
  }
  return parts;
}

// Explicit current-character phrases can be either operand. Keep the offsets
// of the comparison connectors and the saved names on the other side intact.
function maskCurrentPhrases(text) {
  return text.replace(/\b(?:my|our|this)\s+(?:current|active|equipped|live)\b[^.!?;,\r\n\u0000]*?(?=\b(?:to|with|against|vs|versus|from|than|match|(?<=\bcurrent\s(?:build|character)\s)and|as\s+(?:much|many|little|few)|and\s+(?:(?:the|my|our|a|an|that|this)\s+)?(?:saved|other|previous|older|old|another|backup|snapshot|build|character|save))\b|[.!?;,\r\n\u0000]|$)/gi,
    phrase=>'\u0000'.padEnd(phrase.length));
}

function savedComparisonTargets(text) {
  let result='', offset=0;
  for (const {subjectStart,subjectEnd} of savedComparisonParts(text)) {
    if (subjectStart>=subjectEnd) continue;
    result+=text.slice(offset,subjectStart)+'\u0000';
    offset=subjectEnd;
  }
  return maskCurrentPhrases(result+text.slice(offset));
}

function explicitSavedComparison(text,excluded,savedBuildNames=[]) {
  const excludesSave=excluded.some(part=>isSaveExclusion(part) && matchSavedBuildNames(part,savedBuildNames,true).length>0);
  const explicitSave=/\b(?:saved|previous|older|old|earlier|prior|backup|snapshot|archived?|other|another)\s+(?:[\p{L}\p{N}_'\u2019\u00b7|;[\].-]+\s+){0,5}(?:builds?|characters?|saves?|snapshots?)\b|\b(?:my|your|the|a)\s+(?:backup|snapshot|archive)\b|\b(?:check|review|show|use|load|open)\s+(?:(?:my|your|the|a)\s+)?(?:saved|archived|previously\s+saved)\b/iu;
  const buildComparison=/\b(?:builds?|characters?|saves?|snapshots?)\s+(?:(?:is|was|has|had|does|would|did|changed)\s+){0,2}(?:different\s+from|chang(?:e[sd]?|ing)\b|since|against|(?:better|worse)\s+than|instead\s+of)\b|\b(?:against|different\s+from|(?:better|worse)\s+than|instead\s+of|changes?\s+since)\s+(?:(?:my|your|the|this|that)\s+)?(?:current\s+)?(?:builds?|characters?|saves?|snapshots?)\b/i.test(text);
  const pastChangeComparison=/\b(?:what|how|anything|everything)\s+(?:has\s+)?changed\s+(?:from|since|between)\b|\b(?:did|has|have)\s+(?:(?:my|the|our)\s+)?(?:main\s+skill|skills?|gear|items?|passives?|tree|stats?|dps|resistances?|build|character|setup)\s+change\s+(?:from|since|between)\b/i;
  const namedSave=/\b(?:saves?|characters?|builds?|snapshots?)\s+(?:called|named|titled|labelled|labeled)\s+['"\u2018\u201c\[]?[\p{L}\p{N}]/iu.test(text);
  // "My build" alone is not consent. It must be an operand in the comparison.
  const buildOperand=/\bcompar(?:e|ing)\s+(?:(?:with|to|against)\s+|(?:(?:my|your|the|this|our)\s+)?(?:current\s+)?(?:build|character|setup)\s+(?:with|to|against|and)\b)|\b(?:vs\.?|versus|against)\s+(?:(?:my|the|this|our)\s+)?(?:current\s+)?(?:build|character)\b|\b(?:my|our|current)\s+(?:current\s+)?(?:build|character)\s+(?:vs\.?|versus|against)\b/i.test(text);
  return savedComparisonParts(text).some(part=>Number.isFinite(part.targetStart)) ||
    excludesSave || namedSave || explicitSave.test(text) || buildComparison || pastChangeComparison.test(text) || buildOperand;
}

function isCurrentBuildComparison(question,currentBuildNames,savedBuildNames) {
  const {text,excluded}=savedBuildReferences(question);
  return isAmbiguousCurrentComparison(withoutCombatMatchup(comparisonText(text,savedBuildNames)),excluded,currentBuildNames,savedBuildNames);
}

const coachSkillNames=new Set(Object.keys(require('./skill-level-types.json')).map(coachComparisonName));
const BUILD_MARKER=/\b(?:saved|backups?|snapshots?|archives?|archived|previous|older|builds?|characters?|saves?)\b/i;
const EXPLICIT_SAVE=/\b(?:saved|backup|snapshot|archived?|previous|older|old)\b|\b(?:builds?|characters?|saves?)\s+(?:called|named|titled|labelled|labeled)\b/i;
const METRIC_COMPARISON=/\bcompar(?:e|ing)\s+(?:the\s+|my\s+|our\s+)?(?:dps|damage|gear|equipment|items?|passives?|tree|skills?|gems?|defen[cs]es?|survivability|clear(?:\s+speed)?|stats?|performance|output|value|numbers?|scaling|synergy|cost|spirit)\s+(?:of|between)\b/i;
const GAME_TERM=/\b(?:skills?|gems?|supports?|items?|gear|weapons?|rings?|amulets?|flasks?|charms?|curses?|auras?|passives?|notables?|nodes?|keystones?|spells?|attacks?|minions?|mods?|stats?|life|mana|energy\s+shield|es|spirit|armou?r|evasion|resistances?|costs?|dps|damage)\b/i;
const GAME_COMPARISON=new RegExp(String.raw`\bcompar(?:e|ing)\s+(?:(?:the|these|those|my|our|two|current|equipped)\s+)*`+GAME_TERM.source,'i');
const FOLLOWUP=/[,:]\s*(?=(?:my|our|i|we|it|this|that)\b)|(?:[,:]|\b(?:and|then|but)\b|[—–])\s+(?=(?:explain|tell|show|check|help|describe|say|fix|solve|diagnose|how|why|which|what|where|when|should|can|do|does|is|are)\b)/i;

// A metric is not an operand, even if there is a save called "DPS".
function metricPair(text) {
  const metric=METRIC_COMPARISON.exec(text);
  if (!metric) return null;
  const tail=text.slice(metric.index+metric[0].length).split(FOLLOWUP,1)[0].split(/(?<!\bvs)[.!?:;\r\n\u0000]/i,1)[0];
  const pair=tail.trim().split(/\s+(?:and|vs\.?|versus)\s+/i);
  return pair.length===2 ? pair : null;
}

// Questions can put the metric before the two operands or after them.
function savedQuestionPair(text,savedBuildNames) {
  const named=/\bwhich\s+(?:of\s+)?(?:(?:my|our|the)\s+)?saved\s+(?:builds?|characters|saves)\b[^,?!;:\u0000]*[,:]\s*([^,?!;:\u0000]+?)\s+or\s+([^,?!.;:\u0000]+)/i.exec(text);
  if (named) return named.slice(1).map(name=>name.trim());
  // A label on each side fixes the two operands before resolution, even
  // without a leading "compare". Quoted names may contain a connector.
  if (/\bsaved\s+(?:build|character|save)\s+/i.test(text)) {
    const masked=maskSavedLabels(text,savedBuildNames);
    const repeated=/\bsaved\s+(?:build|character|save)\s+([^.!?;,\u0000]+?)\s+(?:vs\.?|versus|and|to|with|against)\s+(?:(?:my|our|the)\s+)?saved\s+(?:build|character|save)\s+([^.!?;,\u0000]+)/id.exec(masked);
    if (repeated) return repeated.indices.slice(1).map(([start,end])=>text.slice(start,end).trim());
  }
  const either=/^\s*is\s+([^,?!;:\u0000]+?)\s+or\s+([^,?!;:\u0000]+?)\s+(?:stronger|better)\b/i.exec(text);
  if (!either || either.slice(1).some(name=>coachSkillNames.has(coachComparisonName(name)) || GAME_TERM.test(name))) return null;
  return either.slice(1);
}

function wholeSavedLabels(slot,names) {
  const key=normalizeSavedBuildKey(slot);
  return matchSavedBuildNames(slot,names).filter(name=>normalizeSavedBuildKey(name)===key);
}

// Before catalog access, admit a possible name. Once known, require a whole
// target so a word inside a skill or stat description cannot authorize a read.
function gameComparisonHasTarget(text,savedBuildNames) {
  const clause=text.split(FOLLOWUP,1)[0].split(/(?<!\bvs)[.!?:;\r\n\u0000]/i,1)[0];
  const operand=/\b(?:with|against|vs\.?|versus|to|(?:of|between)\s+(?:(?:my|our|the|this)\s+)?current\s+(?:build|character)\s+and)\s+(.+)/i.exec(clause)?.[1]?.trim();

  const whole=slot=>{
    const target=coachComparisonName(slot).replace(/^(?:(?:my|our|the|equipped|current) )+/,'');
    if (!target || coachSkillNames.has(target) || !target.replace(new RegExp(GAME_TERM,'gi'),'').trim()) return false;
    if (!Array.isArray(savedBuildNames)) return !GAME_TERM.test(target) || !/\b(?:of|and|or|for)\b/i.test(target);
    return wholeSavedLabels(slot,savedBuildNames).length>0;
  };
  const pair=metricPair(clause);
  if (!operand || pair && !hasBuildMarker(clause,[])) {
    // A metric alone does not identify a save. Both operands must be complete
    // labels, and a skill-to-skill comparison remains local to the build.
    return pair?.every(whole) ?? false;
  }
  if (whole(operand)) return true;
  const slots=operand.split(/\s*,\s*(?:and\s+)?|\s+and\s+|\s*&\s*/i);
  return slots.length>1 && slots.some(whole);
}

function hasBuildMarker(text,excluded) {
  return BUILD_MARKER.test(text) || excluded.some(part=>BUILD_MARKER.test(part));
}

function isAmbiguousCurrentComparison(text,excluded,currentBuildNames,savedBuildNames) {
  // Removing a scenario can leave just the current subject, with no saved operand.
  if (/^\s*(?:(?:can|could|would|will)\s+you\s+)?compare\s+(?:(?:my|our|this|the|current|equipped|active|live)\s+)+(?:build|character|setup)\s*[.!?,;]*\s*$/i.test(text)) return true;
  if (!EXPLICIT_SAVE.test(text)) {
    const game=GAME_COMPARISON.exec(text);
    if (game) return !gameComparisonHasTarget(text.slice(game.index),savedBuildNames);
    if (METRIC_COMPARISON.test(text)) return !gameComparisonHasTarget(text,savedBuildNames);
    const target=/\bcompare\s+(?:(?:my|our|the|this)\s+)?(?:current\s+)?(?:build|character)\s+(?:with|to|against)\s+([^.!?;,\u0000]+)/i.exec(text);
    if (target && coachSkillNames.has(coachComparisonName(target[1]))) return true;
  }
  if (!hasBuildMarker(text,excluded)) {
    // Compare whole operands, so a longer label can still contain a skill name.
    const operands=coachComparisonName(text.replace(/\u0000/g,' ')).split(/\b(?:compare|comparing|with|to|against|vs|versus|and|between|for)\b/);
    if (operands.some(part=>coachSkillNames.has(part.trim().replace(/^(?:(?:my|our|the|current|equipped|active) )+/,'')))) return true;
  }
  if (!SAVE_QUALIFIER.test(text) && /\bwhich\s+(?:skill|gem|support|weapon|item|flask|charm|ring|amulet|curse|aura|setup)\b/i.test(text)) return true;
  if (!Array.isArray(currentBuildNames) || !currentBuildNames.length) return false;
  if (!DIRECT_COMPARISON.test(text)) return false;
  // A possessive on the first skill does not turn the second skill into a save.
  // Preserve explicit build operands and named opt-outs that disambiguate saves.
  if (!SAVE_QUALIFIER.test(text) && !/\b(?:builds?|characters?|called|named)\b/i.test(text) &&
      !excluded.some(part=>isSaveExclusion(part) && matchSavedBuildNames(part,savedBuildNames,true).length)) {
    // Either operand can be equipped. The other skill need not be socketed.
    // Match an operand, not a suffix of a longer label ("Fixture Lightning Spear").
    const operands=coachComparisonName(text).split(/\b(?:compare|comparing|with|to|against|vs|versus|and|between)\b/);
    if (operands.some(part=>{
      const operand=part.trim().replace(/^(?:(?:my|our|the|current|equipped|active) )+/,'')+' ';
      return currentBuildNames.some(name=>operand.startsWith(coachComparisonName(name)+' '));
    })) return true;
  }
  if (explicitSavedComparison(text,excluded,savedBuildNames)) return false;
  const question=' '+coachComparisonName(text)+' ';
  return currentBuildNames.some(value=>{
    const name=coachComparisonName(value);
    return name && question.includes(' '+name+' ');
  });
}

function currentCoachBuildNames(build) {
  const list=value=>Array.isArray(value)?value:[];
  const enabled=row=>row?.pendingNoteOnly!==true && row?.enabled!==false && row?.weaponSetActive!==false &&
    (!Array.isArray(row?.weaponSets) || row.weaponSets.length>0);
  const name=row=>typeof row==='string'?row:row?.name;
  const skills=[...list(build?.skills),...list(build?.skills?.skills),...list(build?.skillGroups)].filter(enabled);
  const gear=[...Object.values(build?.equipped || {}),...list(build?.flasks),...list(build?.charms),...list(build?.jewels)];
  return [...new Set([
    build?.mainSkillName, build?.mainActiveSkillName,
    ...skills.flatMap(row=>[row?.activeSkill,...list(row?.otherActiveGems),...list(row?.triggeredSkills),...list(row?.supports),...list(row?.gems)]
      .filter(enabled).map(name)),
    ...gear.flatMap(item=>[name(item),item?.baseType]),
  ].filter(value=>typeof value==='string'&&value.trim()))];
}

function hasSavedBuildReferenceIntent(question, {currentBuildNames=[],savedBuildNames}={}) {
  if (refusesAllSavedBuilds(question,savedBuildNames)) return false;
  const {text,excluded}=savedBuildReferences(question);
  const scoped=withoutCombatMatchup(comparisonText(text,savedBuildNames));
  if (isAmbiguousCurrentComparison(scoped,excluded,currentBuildNames,savedBuildNames)) return false;
  // A named exclusion clarifies a comparison; it never initiates a read by itself.
  return DIRECT_COMPARISON.test(scoped) || explicitSavedComparison(scoped,[]) || Boolean(savedQuestionPair(scoped,savedBuildNames));
}

// Defer a possible named exclusion until the desktop can check its catalog.
function needsSavedBuildCatalog(question,currentBuildNames) {
  const {excluded}=savedBuildReferences(question);
  return hasSavedBuildReferenceIntent(question,{currentBuildNames:excluded.some(isSaveExclusion)?[]:currentBuildNames});
}

function excludedSavedBuilds(question,savedBuildNames) {
  return [...new Set(savedBuildReferences(question).excluded.flatMap(part=>matchSavedBuildNames(part,savedBuildNames,true)))];
}

function savedNameCatalog(savedBuildNames) {
  const names = new Map();
  for (const raw of array(savedBuildNames).slice(0, 500)) {
    const item = typeof raw === 'string' ? raw : raw?.characterName;
    const label = safeLabel(item);
    const key = normalizeSavedBuildKey(label);
    if (!key) continue;
    const group = names.get(key) || new Set();
    group.add(label);
    names.set(key, group);
  }
  return names;
}

const LABEL_QUOTES=/(?<![\p{L}\p{N}])(?:"[^"\r\n]*"|“[^”\r\n]*”|'(?:[^'\r\n]|'(?=[\p{L}\p{N}]))*'(?![\p{L}\p{N}])|‘(?:[^’\r\n]|’(?=[\p{L}\p{N}]))*’(?![\p{L}\p{N}]))/gu;
// Resolve list boundaries before consulting the catalog. A missing entry
// consumes its entire slot and cannot lend its prefix to another mention.
function pluralSavedTargets(text,savedBuildNames,slots) {
  const masked=maskSavedLabels(text,savedBuildNames);
  const markers=[...masked.matchAll(/\b(?:(?:saved|archived|backup|snapshot|previous|older)\s+(?:builds|characters|saves)(?:\s+(?:called|named|titled|labelled|labeled))?|(?:builds|characters|saves)\s+(?:called|named|titled|labelled|labeled)|saved\s+(?:build|character|save)(?=\s*[:—–-]))(?:\s*[:—–-]\s*|\s+)/gi)];
  if (!markers.length) {
    // One label with an unqualified tail still needs two exact names.
    const single=/\bsaved\s+(?:build|character|save)\s+/i.exec(masked);
    if (!single) return null;
    const start=single.index+single[0].length;
    const tail=masked.slice(start).split(/(?<!\bvs)[.!?:;,\u0000]/i,1)[0];
    const join=/\s+(?:vs\.?|versus|and|to|with|against)\s+/i.exec(tail);
    if (!join) return null;
    const first=wholeSavedLabels(text.slice(start,start+join.index),savedBuildNames);
    const second=wholeSavedLabels(text.slice(start+join.index+join[0].length,start+tail.length),savedBuildNames);
    return first.length===1 && second.length===1 ? [...new Set([...first,...second])] : null;
  }
  const catalog=savedNameCatalog(savedBuildNames), found=new Set();
  for (const marker of markers) {
    let start=marker.index+marker[0].length;
    const boundary=/(?<join>,\s*(?:(?:and|or|&)\s+)?|\s*&\s*|\s+(?:and|or|vs\.?|versus|against|with|to)\s+)|\s+(?:for|in|on|from|at|by|as)\b|[!?:;\u0000]|\.(?![\p{L}\p{N}])|$/giu;
    boundary.lastIndex=start;
    for (const end of masked.matchAll(boundary)) {
      let slot=text.slice(start,end.index).trim();
      if (!end.groups.join) slot=slot.replace(/\s+(?:please|thanks|thank\s+you|now|first|too|as\s+well|for\s+me)\s*$/i,'');
      if (/^(?:(?:my|our|the|this)\s+)?(?:current|equipped|active|live)\b|\s+(?:is|are|was|were|has|have|had|does|do|did|can|could|will|would|should|deals?|hits?|uses?|gives?|loses?|costs?|requires?)\b/i.test(masked.slice(start,end.index))) break;
      const candidates=[...(catalog.get(normalizeSavedBuildKey(slot)) || [])];
      const quoted=/^["'‘“]/.test(slot);
      const exact=candidates.filter(label=>literalLabel(label)===(quoted ? slot.slice(1,-1).trim() : slot));
      const resolved=quoted || exact.length ? exact : candidates;
      if (slot) slots?.push({slot,resolved});
      if (resolved.length===1) found.add(resolved[0]);
      if (!end.groups.join) break;
      start=end.index+end[0].length;
    }
  }
  return [...found];
}

// Keep an unresolved, explicitly requested second save distinct from a
// one-save comparison against the current character.
function missingSavedTarget(question,names) {
  const {text,excluded}=savedBuildReferences(question);
  if (excluded.length || !hasSavedBuildReferenceIntent(question,{savedBuildNames:names})) return '';
  const asked=comparisonText(text,names);
  const questionPair=savedQuestionPair(asked,names);
  const slots=[];
  if (questionPair) {
    for (const slot of questionPair) slots.push({slot,resolved:wholeSavedLabels(slot,names)});
    if (!EXPLICIT_SAVE.test(asked) && !slots.some(row=>row.resolved.length)) return '';
  } else {
    if (!DIRECT_COMPARISON.test(asked) ||
        savedComparisonParts(asked).some(part=>Number.isFinite(part.subjectStart))) return '';
    pluralSavedTargets(asked,names,slots);
  }
  if (slots.length!==2) return '';
  const missing=slots.find(row=>!row.resolved.length)?.slot;
  if (!missing) return '';
  const original=question.normalize('NFKC');
  const at=original.toLowerCase().indexOf(missing);
  return at<0 ? missing : original.slice(at,at+missing.length);
}

function findMentionedSavedBuilds(question, savedBuildNames, {currentBuildNames=[]}={}) {
  if (!hasSavedBuildReferenceIntent(question,{currentBuildNames,savedBuildNames})) return [];
  const {text,excluded}=savedBuildReferences(question);
  const namedOnly=excluded.some(part=>OTHER_SAVES.test(part));
  const refused=new Set(excluded.flatMap(part=>matchSavedBuildNames(part,savedBuildNames,true)));
  const asked=comparisonText(text,savedBuildNames);
  const questionPair=savedQuestionPair(asked,savedBuildNames);
  if (questionPair) return [...new Set(questionPair.flatMap(slot=>wholeSavedLabels(slot,savedBuildNames)))].filter(name=>!refused.has(name));
  const targets=pluralSavedTargets(asked,savedBuildNames);
  if (targets) return targets.filter(name=>!refused.has(name));
  const pair=!hasBuildMarker(asked,excluded) && metricPair(asked);
  if (pair) return [...new Set(pair.flatMap(slot=>wholeSavedLabels(slot,savedBuildNames)))].filter(name=>!refused.has(name));
  const current=new Set((Array.isArray(currentBuildNames)?currentBuildNames:[]).map(coachComparisonName).filter(Boolean));
  const allowSkillNames=hasBuildMarker(text,excluded);
  // Punctuation inside a resolved label (for example "Storm; Bossing")
  // belongs to that name, so mask it before finding clause boundaries.
  const mentions=[];
  let scoped=asked;
  matchSavedBuildNames(asked,savedBuildNames,false,(name,index,end)=>{
    mentions.push({name,index,end});
    const label=asked.slice(index,end);
    if (/[.!?;]/.test(label) && literalLabel(name).includes(label))
      scoped=scoped.slice(0,index)+label.replace(/[.!?;]/g,'_')+scoped.slice(end);
  });
  // A follow-up question can start after a comma or conjunction as well.
  scoped=scoped.replace(new RegExp(FOLLOWUP,'gi'),
    separator=>'\u0000'.padEnd(separator.length));
  const parts=savedComparisonParts(scoped);
  const masked=maskCurrentPhrases(asked);
  const explicit=SAVE_QUALIFIER.test(asked);
  const explicitTarget=/\b(?:(?:saved|archived|backup|snapshot)\s+(?:builds?|characters?|saves?)|(?:builds?|characters?|saves?)\s+(?:called|named|titled|labelled|labeled))\s+["'‘“\[]?[\p{L}\p{N}]/iu.test(asked);
  const namedTargets=new Set();
  let savedEnd=-1;
  // Rank each occurrence after resolving overlapping labels. A later explicit
  // mention can promote a name, but a refusal vetoes every occurrence.
  const tiers=[new Set(),new Set(),new Set()];
  mentions.forEach(({name,index,end})=>{
    if (masked[index]!==asked[index] || !allowSkillNames && coachSkillNames.has(coachComparisonName(name))) return;
    const part=parts.find(row=>row.clauseStart<=index && index<row.end);
    const local=current.has(coachComparisonName(name));
    if (part && index>=part.subjectStart && index<part.subjectEnd) return;
    // Bind a qualifier to its own name or a contiguous list of targets.
    // It cannot authorize an equipped skill mentioned in a later description.
    const prefix=asked.slice(part?.clauseStart ?? 0,index);
    const direct=/\b(?:(?:saved|previous|older|old|earlier|prior|backup|snapshot|archived?|other|another)\s+(?:(?:builds?|characters?|saves?)\s+)?(?:(?:called|named|titled|labelled|labeled)\s+)?|(?:builds?|characters?|saves?)\s+(?:called|named|titled|labelled|labeled)\s+)["'‘“\[]?$/i.test(prefix);
    const joiner=savedEnd<0 ? '' : asked.slice(savedEnd,index).replace(/^["'’”\]]|["'‘“\[]$/g,'').trim();
    const listed=/^(?:,|,?\s*(?:and|or|&))$/.test(joiner);
    // A new subject can follow the same conjunction as a list of saves.
    if (listed && !direct && ((local && /^,\s*and$/.test(joiner)) ||
        /^["'’”\]]?\s+(?:is|are|was|were|has|have|had|does|do|did|can|could|will|would|should|deals?|hits?|uses?|gives?|loses?|costs?|requires?)\b/i.test(asked.slice(end)))) return;
    if (!direct && !/\b(?:saved|build|character|called|named)\s+$/i.test(prefix) &&
        /^\s+(?:gem|skill|support|aura|curse|flask|charm|ring|amulet|weapon|wand|staff|bow|shield|helmet|boots|gloves|belt|jewel|passive|node|notable|keystone)\b/i.test(asked.slice(end))) return;
    if (direct || listed) {
      savedEnd=end;
      if (!refused.has(name)) namedTargets.add(name);
      return;
    }
    if (!part?.intent || refused.has(name) || namedOnly && index<part.targetStart) return;
    if (local && (explicit || /\b(?:my (?:main )?(?:skill|gem|weapon) is|i(?:['’]m| am) using|i (?:run|use))\s*$/i.test(prefix))) return;
    const qualified=index>=part.targetStart;
    tiers[qualified ? 0 : local ? 2 : 1].add(name);
  });
  // Missing, ambiguous and vetoed targets cannot authorize unrelated matches.
  const matches=explicitTarget || savedEnd>=0 ? [...namedTargets] : [...new Set(tiers.flatMap(tier=>[...tier]))];
  if (!EXPLICIT_SAVE.test(text) && !excluded.some(part=>EXPLICIT_SAVE.test(part)) &&
      matches.every(name=>coachSkillNames.has(coachComparisonName(name)))) return [];
  return matches;
}

function matchSavedBuildNames(q, savedBuildNames, excludeAmbiguous=false, visit=null) {
  // A masked filename/path is a boundary, not a space that can join two parts of a saved name.
  const literal=literalLabel(q);
  const tokens=[...literal.matchAll(/[\p{L}\p{N}]+|[\[\]]|\u0000/gu)];
  // Quotation marks bind the entire target. Apostrophes inside names and
  // contractions are not opening or closing delimiters.
  const quotes=[...literal.matchAll(LABEL_QUOTES)];
  const names=savedNameCatalog(savedBuildNames);
  const candidates = [];
  for (const [key, matches] of names) {
    const needle = key.split(' ');
    for (let i = 0; i + needle.length <= tokens.length; i += 1) {
      if (!needle.every((part,j)=>part===tokens[i+j][0])) continue;
      // A short bare name cannot borrow the boundaries of a bracketed name.
      if (needle[0]!=='[' && tokens[i-1]?.[0]==='[' || needle.at(-1)!==']' && tokens[i+needle.length]?.[0]===']') continue;
      const start=tokens[i].index, last=tokens[i+needle.length-1];
      const end=last.index+last[0].length;
      const before=literal.slice(0,start), after=literal.slice(end);
      if (/[\p{L}\p{N}][_.-]$/u.test(before) || /^[_.-][\p{L}\p{N}]/u.test(after)) continue;
      const quoted=quotes.find(q=>q.index<end && q.index+q[0].length>start);
      if (quoted && !(excludeAmbiguous && refusedSaveClause(quoted[0].slice(1,-1)))) {
        const exact=[...matches].filter(name=>literalLabel(name)===quoted[0].slice(1,-1).trim());
        if (exact.length) candidates.push({start:i,end:i+needle.length,matches:new Set(exact)});
        continue;
      }
      // A singular explicit target continues up to a connector or punctuation.
      // Descriptive clauses and coordinated names can follow a complete target.
      if (!excludeAmbiguous && /\b(?:saved|archived|backup|snapshot)\s+(?:build|save|character)\s+(?:(?:called|named|titled|labelled|labeled)\s+)?$|\b(?:build|save|character)\s+(?:called|named|titled|labelled|labeled)\s+$/i.test(before) &&
          /^(?:\s+|\s*[·•|—–\-/:]\s*)[\p{L}\p{N}_]/u.test(after) &&
          !/^\s+(?:to|with|against|vs|versus|for|in|on|from|and|or|as|at|by|than|please|is|was|has|had|does|did|can|could|will|would|should|must|uses?|deals?|requires?)\b/i.test(after)) continue;
      const literalMatches=[...matches].filter(name=>{
        const label=literalLabel(name);
        const lead=label.search(/[\p{L}\p{N}\[\]]/u);
        const start=tokens[i].index-lead;
        return lead>=0 && start>=0 && literal.slice(start,start+label.length)===label;
      });
      const identities=new Set(literalMatches.map(normalizeCoachSavedIdentity));
      const narrowed=identities.size===1?[...matches].filter(name=>identities.has(normalizeCoachSavedIdentity(name))):[...matches];
      candidates.push({start:i,end:i+needle.length,matches:new Set(narrowed)});
    }
  }
  candidates.sort((a,b)=>(b.end-b.start)-(a.end-a.start) || a.start-b.start);
  const accepted = [];
  for (const candidate of candidates) {
    if (accepted.some(row=>candidate.start<row.end && row.start<candidate.end)) continue;
    // A longer ambiguous mention also precludes guessing a shorter name inside it.
    accepted.push(candidate);
  }
  const found=new Set();
  for (const row of accepted.sort((a,b)=>a.start-b.start)) {
    for (const name of row.matches.size===1 || excludeAmbiguous ? [...row.matches] : []) {
      const last=tokens[row.end-1];
      visit?.(name,tokens[row.start].index,last.index+last[0].length);
      found.add(name);
    }
  }
  return [...found];
}

// Which list of its own an import keeps this slot in, or ''.
const listKind = key => /^flask\b/.test(key) ? 'flask' : /^charm\b/.test(key) ? 'charm' : /^(?:tree )?jewel\b/.test(key) ? 'jewel' : '';

// Match only known equipment slot families. Use the same rule when taking a saved snapshot.
function normalizeCoachSavedSlot(value) {
  if (typeof value!=='string' || value.length>45 || /[\u0000-\u001f\u007f-\u009f]/.test(value)) return '';
  const slot=value.trim().replace(/\s+/g,' ').replace(/’/g,"'");
  const swap=/^weapon\s*(?:([12])\s+swap|swap\s+([12]))$/i.exec(slot);
  if (swap) return 'Weapon '+(swap[1] || swap[2])+' Swap';
  const arm=/^(?:arm|(?:transcendent )?limb)\s*([12])$/i.exec(slot);
  if (arm) return 'Arm '+arm[1];
  const leg=/^(?:transcendent )?leg\s*([12])$/i.exec(slot);
  if (leg) return 'Leg '+leg[1];
  const coin=/^prospero'?s coin\s*([12])$/i.exec(slot);
  if (coin) return "Prospero's Coin "+coin[1];
  const jewel=/^(?:tree )?jewel\s+(\d{1,16})$/i.exec(slot);
  if (jewel) return 'Tree Jewel '+jewel[1].replace(/^0+(?=\d)/,'');
  return /^(?:weapon|main hand|off hand|shield|focus|quiver|helmet|body armou?r|gloves|boots|amulet|ring|belt|flask|charm|(?:tree )?jewel)(?: [A-Za-z0-9 ()_-]{1,26})?$/i.test(slot) ? slot : '';
}

function slotted(build) {
  const worn = [build?.equipped, build?.gear?.gear, build?.gear].find(record);
  const rows = new Map();
  for (const [slot,item] of Object.entries(worn || {}).slice(0,80)) {
    const label=normalizeCoachSavedSlot(slot);
    if (record(item) && label) rows.set(norm(label), {slot:quote(label),item});
  }
  // Saves without a list of flasks, charms or jewels say nothing about them. That is not the same as empty slots.
  const known = {};
  for (const [kind,max] of [['flask',12],['charm',12],['jewel',30]]) {
    const list = build?.[kind+'s'];
    for (const item of array(list).slice(0,max)) {
      const slot = normalizeCoachSavedSlot(item?.slot);
      if (listKind(norm(slot)) !== kind) continue;
      const old = rows.get(norm(slot));
      if (!old || norm(nameOf(old.item)) === norm(nameOf(item))) rows.set(norm(slot), {slot:quote(slot),item:{...old?.item,...item}});
    }
    known[kind] = Array.isArray(list) ? list.length<=max : [...rows.keys()].some(key=>listKind(key)===kind);
  }
  return {rows, known, complete:!!worn && build?.equipmentComplete !== false && build?.gear?.equipmentComplete !== false && !build?.localSizeLimit?.omittedGearSlots?.length};
}

const ITEM_TRAITS={quality:'quality',catalyst:'catalyst type',catalystQuality:'catalyst quality',sockets:'sockets',itemLevel:'item level',rarity:'rarity',weaponSetActive:'weapon-set availability'};
function itemTrait(item,field) {
  const value=item?.[field];
  if (field==='weaponSetActive') return typeof value==='boolean'?value:null;
  if (typeof value==='number') return Number.isFinite(value)?value:null;
  if (typeof value!=='string') return null;
  const label=quote(value);
  if (!label) return null;
  if (field==='rarity') return label.toLowerCase();
  const numeric=/^(\d{1,5}(?:\.\d{1,2})?)%?$/.exec(label);
  return numeric?Number(numeric[1]):label;
}
function itemTraitText(field,value) {
  if (value==null) return 'not reported';
  if (field==='weaponSetActive') return value?'active':'inactive';
  if (['quality','catalystQuality'].includes(field) && typeof value==='number') return value+'%';
  return String(value);
}

const MOD_STATUS_LABELS={craftedMods:'crafted',fracturedMods:'fractured',desecratedMods:'desecrated',
  sanctifiedMods:'sanctified',bloodmarkedMods:'bloodmarked',mutatedMods:'mutated'};
// These fields first became part of the XML projection in parser 18.
const DETAIL_PARSER_VERSION=18;
const detailVersion=build=>Number.isSafeInteger(build?.parserVersion) && build.parserVersion>0 ?
  build.parserVersion>=DETAIL_PARSER_VERSION : null;
const modStatusReported=item=>Object.keys(MOD_STATUS_LABELS).some(field=>Array.isArray(item?.[field]));
const modStatusShape=item=>Object.fromEntries(Object.keys(MOD_STATUS_LABELS).map(field=>
  [field,array(item?.[field]).slice(0,30).map(quote).filter(Boolean).sort(compare)]));

function itemShape(item,withStatus=true,withMutation=true) {
  const lines = coachItemModLines(item,quote,30,{includeEnchants:true}).sort(compare);
  const active = item?.flaskActive ?? item?.active;
  const anoints = sorted(itemAnoints(item).map(quote).filter(Boolean));
  const modStatus=modStatusShape(withStatus?item:null);
  if (!withMutation) modStatus.mutatedMods=[];
  return {name:nameOf(item),base:quote(item?.baseType), lines,anoints,modStatus,
    active:typeof active==='boolean'?active:null, flaskType:inferFlaskType(item),
    corrupted:typeof item?.corrupted==='boolean'?item.corrupted:null,
    mirrored:item?.mirrored===true,sanctified:item?.sanctified===true,unmodifiable:item?.unmodifiable===true,
     openSlots:Number.isSafeInteger(item?.openSlots)&&item.openSlots>=0&&item.openSlots<=12?item.openSlots:null,
     traits:Object.fromEntries(Object.keys(ITEM_TRAITS).map(field=>[field,itemTrait(item,field)])),
    // Two of the same rune are not one.
    runes:array(item?.runes).slice(0,12).map(nameOf).filter(Boolean).sort(compare)};
}
const listDiff = (now, old) => ({added:now.filter(v=>!old.includes(v)),removed:old.filter(v=>!now.includes(v)),shared:now.filter(v=>old.includes(v))});
const display = (rows,n=5) => rows.slice(0,n).join(', ') + (rows.length>n?' (+'+(rows.length-n)+' more)':'');
const physical = lines => lines.find(row=>/^\s*[+]?\d+(?:\.\d+)?% increased physical damage$/i.test(row));

function diffGear(active, saved) {
  const now=slotted(active), old=slotted(saved);
  const gear={changed:[],unchanged:[],unknown:[]}, flasks={changed:[],unchanged:[],unknown:[]};
  const activeVersion=detailVersion(active), savedVersion=detailVersion(saved);
  let statusIncomplete=false, mutationIncomplete=false;
  // Weapons first: only the first few changes are written out, and a weapon matters most.
  const isWeapon=key=>/^(?:weapon|main hand|off hand)\b/.test(key);
  const keys=sorted([...now.rows.keys(),...old.rows.keys()]);
  for (const key of [...keys.filter(isWeapon),...keys.filter(key=>!isWeapon(key))]) {
    const a=now.rows.get(key), b=old.rows.get(key), slot=a?.slot || b.slot;
    const out=/^flask\b/.test(key)?flasks:gear;
    const kind=listKind(key);
    const known=side=>side.complete && (!kind || side.known[kind]);
    if ((!a && !known(now)) || (!b && !known(old))) { out.unknown.push(slot); continue; }
    const aReported=modStatusReported(a?.item), bReported=modStatusReported(b?.item);
    const statusComparable=activeVersion!==false && savedVersion!==false &&
      !(activeVersion===null && !aReported && (savedVersion===true || bReported) ||
        savedVersion===null && !bReported && (activeVersion===true || aReported));
    const aMutation=active?.coachMutationEvidence===1 || Array.isArray(a?.item?.mutatedMods);
    const bMutation=saved?.coachMutationEvidence===1 || Array.isArray(b?.item?.mutatedMods);
    const mutationComparable=aMutation===bMutation ||
      !(a?.item?.mutatedMods?.length || b?.item?.mutatedMods?.length || activeVersion===true && savedVersion===true);
    if (a && b && !statusComparable) statusIncomplete=true;
    if (a && b && statusComparable && !mutationComparable) mutationIncomplete=true;
    const current=a && itemShape(a.item,statusComparable,mutationComparable), previous=b && itemShape(b.item,statusComparable,mutationComparable);
    const name = row => row ? row.name || row.base || 'unnamed item' : 'empty';
    const activeText = row => row?.active===true?'active':row?.active===false?'inactive':'active state unknown';
    if (a && b && JSON.stringify(current)===JSON.stringify(previous)) {
      if (!statusComparable) out.unknown.push(slot+' (modifier status not recorded on both builds)');
      else if (!mutationComparable) out.unknown.push(slot+' (mutation status not recorded on both builds)');
      else out.unchanged.push(slot+': '+name(current)+(out===flasks?' ('+activeText(current)+')':''));
      continue;
    }
    const itemChange=slot+': '+name(previous)+' → '+name(current);
    const details=[];
    const corruption=row=>row.corrupted===true?'corrupted':row.corrupted===false?'not corrupted':'corruption not reported';
    if (previous && current && previous.corrupted!==current.corrupted)
      details.push(corruption(previous)+' → '+corruption(current));
    if (previous && current && previous.mirrored!==current.mirrored) {
      const mirror=(row,source)=>row.mirrored?'mirrored':source?.mirrored===false?'not mirrored':'mirror status not reported';
      details.push(mirror(previous,b.item)+' → '+mirror(current,a.item));
    }
    if (previous && current && previous.sanctified!==current.sanctified) {
      const status=(row,source)=>row.sanctified?'sanctified':source?.sanctified===false?'not sanctified':'sanctification not reported';
      details.push(status(previous,b.item)+' → '+status(current,a.item));
    }
    if (previous && current && previous.unmodifiable!==current.unmodifiable) {
      const status=(row,source)=>row.unmodifiable?'Unmodifiable':source?.unmodifiable===false?'not Unmodifiable':'lock status not reported';
      details.push(status(previous,b.item)+' → '+status(current,a.item));
    }
    if (previous && current && previous.openSlots!==current.openSlots)
      details.push('open crafting slots: '+(previous.openSlots ?? 'not reported')+' → '+(current.openSlots ?? 'not reported'));
    if (previous && current) {
      for (const [field,label] of Object.entries(ITEM_TRAITS)) {
        if (previous.traits[field]!==current.traits[field]) details.push(label+': '+
          itemTraitText(field,previous.traits[field])+' → '+itemTraitText(field,current.traits[field]));
      }
      for (const [field,label] of Object.entries(MOD_STATUS_LABELS)) {
        const before=previous.modStatus[field], after=current.modStatus[field];
        if (JSON.stringify(before)!==JSON.stringify(after))
          details.push(label+' modifiers: '+(display(before,2) || 'none')+' → '+(display(after,2) || 'none'));
      }
      if (previous.flaskType!==current.flaskType) details.push('flask type: '+(previous.flaskType || 'not reported')+' → '+(current.flaskType || 'not reported'));
    }
    const remaining=[...(previous?.lines || [])];
    const added=(current?.lines || []).filter(line=>{
      const index=remaining.indexOf(line);
      if (index<0) return true;
      remaining.splice(index,1);
      return false;
    });
    const mods={added,removed:remaining};
    const oldPhys=physical(previous?.lines || []), newPhys=physical(current?.lines || []);
    if (oldPhys && newPhys && oldPhys!==newPhys) details.push('Physical Damage roll: '+oldPhys+' → '+newPhys);
    const gain=mods.added.filter(v=>v!==newPhys || !oldPhys), loss=mods.removed.filter(v=>v!==oldPhys || !newPhys);
    if (gain.length) details.push('now '+display(gain,3));
    if (loss.length) details.push('previously '+display(loss,3));
    if (previous?.base && current?.base && previous.base!==current.base) details.push(previous.base+' → '+current.base);
    if (String(previous?.runes || '')!==String(current?.runes || '')) details.push('runes: '+(display(previous?.runes || [],4) || 'none')+' → '+(display(current?.runes || [],4) || 'none'));
    // What a jewel allocates is no anoint. It is among the modifiers above.
    const anoints=kind==='jewel' ? listDiff([],[]) : listDiff(current?.anoints || [],previous?.anoints || []);
    if (anoints.removed.length) details.push('lost anoints: '+display(anoints.removed));
    if (anoints.added.length) details.push('new anoints: '+display(anoints.added));
    if (out===flasks) details.push(activeText(previous)+' → '+activeText(current));
    out.changed.push(itemChange+(details.length?' ('+details.join('; ')+')':' (equipped details changed)'));
  }
  return {gear, flasks, statusIncomplete, mutationIncomplete};
}

function skillShape(build, hasThirdSet) {
  const section = record(build?.skills) ? build.skills : build;
  const list = [section?.skills,section?.skillGroups,section?.headlessSkills].find(Array.isArray)
    ?.slice(0,100).filter(group=>group?.pendingNoteOnly!==true);
  const rows = new Map();
  const complete = !!list && !section?.headlessSkillsTruncated && !build?.localSizeLimit?.omittedSkillGroups?.length;
  for (const group of array(list)) {
    const main = group?.activeSkill || array(group?.gems).find(g=>g?.isSupport!==true);
    const label = nameOf(main) || nameOf(group);
    if (!label) continue;
    const gem = row => {
      let sets=Array.isArray(row?.weaponSets)?sorted(row.weaponSets.map(Number).filter(set=>[1,2,3].includes(set))):
        [1,2,3].includes(Number(row?.weaponSet))?[Number(row.weaponSet)]:null;
      if (!hasThirdSet && sets) sets=sets.filter(set=>set!==3);
      return {name:nameOf(row),level:Number.isInteger(row?.level)?row.level:null,
        quality:Number.isFinite(row?.quality)?row.quality:null,enabled:row?.enabled!==false,sets};
    };
    // These lists describe the same sockets. Match the nth copy of a gem
    // across lists, retaining distinct copies and their individual details.
    const merge = (...lists) => {
      const copies=new Map();
      for (const list of lists) {
        const seen=new Map();
        for (const raw of list) {
          const next=gem(raw), id=norm(next.name);
          if (!id) continue;
          const index=seen.get(id) || 0, group=copies.get(id) || [];
          seen.set(id,index+1);
          const prior=group[index];
          group[index]=prior?{...next,level:next.level ?? prior.level,quality:next.quality ?? prior.quality,
            enabled:typeof raw?.enabled==='boolean'?next.enabled:prior.enabled,sets:next.sets ?? prior.sets}:next;
          copies.set(id,group);
        }
      }
      return [...copies.values()].flat().sort((a,b)=>compare(a.name,b.name) || compare(JSON.stringify(a),JSON.stringify(b)));
    };
    const sockets=array(group.gems);
    const triggers=array(group.triggeredSkills);
    const activeGemNames=new Set([...sockets,...array(group.otherActiveGems),main]
      .filter(row=>row?.isSupport===false).concat(triggers).map(row=>norm(nameOf(row))));
    const supports=merge(sockets.filter(g=>g?.isSupport===true),
      array(group.supports).filter(row=>row?.isSupport!==false && !activeGemNames.has(norm(nameOf(row)))));
    // The parser can select a later enabled copy as the main skill. Remove
    // that same socket, leaving disabled or differently levelled copies intact.
    const sameName=g=>g?.isSupport!==true && norm(nameOf(g))===norm(label);
    const sameLevel=g=>sameName(g) && g?.level===main?.level;
    const sameState=g=>sameLevel(g) && (g?.enabled!==false)===(main?.enabled!==false);
    const primarySets=JSON.stringify(gem(main).sets);
    let primary=sockets.findIndex(g=>sameState(g) && JSON.stringify(gem(g).sets)===primarySets);
    if (primary<0) primary=sockets.findIndex(sameState);
    if (primary<0) primary=sockets.findIndex(sameLevel);
    if (primary<0) primary=sockets.findIndex(sameName);
    const otherGems=merge(triggers,sockets.filter((g,i)=>g?.isSupport!==true && i!==primary),
      array(group.otherActiveGems));
    // Normalize each build separately. Set III alone is unavailable without
    // Manifold Master, not an unrestricted or moved skill.
    const socket=quote(group.slot);
    const unavailableSocket=!hasThirdSet && coachWeaponSet(socket)===3;
    const sets=unavailableSocket?[]:Array.isArray(group.weaponSets)?sorted(group.weaponSets.map(Number).filter(set=>
      [1,2,3].includes(set) && (set!==3 || hasThirdSet))):null;
    const row = {label,main:gem(main || label), supports, otherGems, slot:unavailableSocket?'':socket,sets,enabled:group.enabled!==false};
    const key = norm(label);
    const groupRows = rows.get(key) || [];
    groupRows.push(row);
    rows.set(key,groupRows);
  }
  for (const groupRows of rows.values()) groupRows.sort((a,b)=>compare(JSON.stringify(a),JSON.stringify(b)));
  // The selection is separate from the inventory of socketed skills.
  const rawIndex=build?.mainSocketGroup ?? section?.mainSocketGroup;
  const index=Number.isSafeInteger(rawIndex)&&rawIndex>=1&&rawIndex<=100?rawIndex:null;
  const selected=array(list).find(group=>index!==null && (group?.socketGroupIndex ?? group?.index)===index);
  const reported=quote(build?.mainSkillName ?? section?.mainSkillName,100);
  const name=reported && !/^unknown skill$/i.test(reported)?reported:
    nameOf(selected?.activeSkill)||quote(selected?.displayLabel||selected?.label,100);
  const activeIndex=selected?.mainActiveSkill ?? build?.mainActiveSkill ?? section?.mainActiveSkill;
  const subIndex=Number.isSafeInteger(activeIndex)&&activeIndex>=1&&activeIndex<=100?activeIndex:null;
  const recorded=build?.mainActiveSkillName || section?.mainActiveSkillName || selected?.mainActiveSkillName;
  const reviewedSet=coachActiveWeaponSet(build,null) ?? coachActiveWeaponSet(section,null);
  const subName=quote(selected ? savedMainActiveSkillName(selected,subIndex,recorded,reviewedSet) : recorded,100);
  const triggerName=selected?.isMetaGroup || /(?:→|->)/.test(name)
    ? nameOf(selected?.activeSkill) || name.split(/\s+(?:→|->)\s+/)[0] : '';
  return {rows,complete,main:(name||index!==null)?{name:triggerName || name,index,subName,subIndex}:null};
}

function diffSkills(active,saved,activeHasThird,savedHasThird) {
  const a=skillShape(active,activeHasThird),b=skillShape(saved,savedHasThird);
  const reportsSets=side=>[...side.rows.values()].some(groups=>groups.some(row=>
    [row.main,...row.supports,...row.otherGems].some(gem=>gem.sets!==null)));
  const activeVersion=detailVersion(active), savedVersion=detailVersion(saved);
  const bothHaveSets=activeVersion!==false && savedVersion!==false &&
    !(activeVersion===null && !reportsSets(a) && (savedVersion===true || reportsSets(b)) ||
      savedVersion===null && !reportsSets(b) && (activeVersion===true || reportsSets(a)));
  if (!bothHaveSets) for (const side of [a,b]) {
    for (const [key,groups] of side.rows) {
      const strip=gem=>({...gem,sets:null});
      side.rows.set(key,groups.map(row=>({...row,main:strip(row.main),supports:row.supports.map(strip),otherGems:row.otherGems.map(strip)})
        ).sort((first,second)=>compare(JSON.stringify(first),JSON.stringify(second))));
    }
  }
  const out={changed:[],unchanged:[],unknown:[],mainSkillChange:null,gemSetsIncomplete:!bothHaveSets};
  if (a.main && b.main) {
    const knownNames=a.main.name && b.main.name;
    const knownIndices=a.main.index!==null && b.main.index!==null;
    const sameGroup=knownIndices && a.main.index===b.main.index;
    const distinctSubNames=a.main.subName && b.main.subName && norm(a.main.subName)!==norm(b.main.subName);
    if (distinctSubNames) out.mainSkillChange=b.main.subName+' → '+a.main.subName;
    else if (knownNames && norm(a.main.name)!==norm(b.main.name)) {
      out.mainSkillChange=b.main.name+' → '+a.main.name;
    } else if (sameGroup && !a.main.subName && !b.main.subName && a.main.subIndex!==null &&
        b.main.subIndex!==null && a.main.subIndex!==b.main.subIndex) {
      out.mainSkillChange='selection '+b.main.subIndex+' → '+a.main.subIndex+' within the same socket group (skill names not reported)';
    } else if (knownIndices && a.main.index!==b.main.index) {
      out.mainSkillChange=(b.main.name?b.main.name+' ':'')+'(group '+b.main.index+') → '+
        (a.main.name?a.main.name+' ':'')+'(group '+a.main.index+')';
    }
  }
  const gemSets=sets=>sets===null?'':sets.length?' [weapon set '+sets.join('/')+']':' [disabled on every weapon set]';
  const gems = rows => {
    const counts=new Map();
    for (const g of rows) {
      const label=g.name+(g.level!==null?' lv '+g.level:'')+(g.quality!==null?', '+g.quality+'% quality':'')+
        (g.enabled?'':' (disabled)')+gemSets(g.sets);
      counts.set(label,(counts.get(label) || 0)+1);
    }
    return [...counts].map(([label,n])=>n>1?label+' (x'+n+')':label);
  };
  const core=row=>row.label+(row.main.level===null?'':' lv '+row.main.level)+
    (row.main.quality===null?'':', '+row.main.quality+'% quality')+(row.enabled?'':' (disabled)')+gemSets(row.main.sets);
  const links=row=>row ? (row.slot?' in '+row.slot:'')+gemSets(row.sets)+
    (row.supports.length?' with '+display(gems(row.supports)):'')+(row.otherGems.length?' plus '+display(gems(row.otherGems)):'') : '';
  const desc=row=>core(row)+links(row);
  for (const key of sorted([...a.rows.keys(),...b.rows.keys()])) {
    const now=[...(a.rows.get(key)||[])], old=[...(b.rows.get(key)||[])];
    for (let i=now.length-1;i>=0;i-=1) {
      const exact=old.findIndex(row=>JSON.stringify(row)===JSON.stringify(now[i]));
      if (exact<0) continue;
      const same=now.splice(i,1)[0];
      if (bothHaveSets) out.unchanged.unshift(desc(same));
      else out.unknown.push(same.label+' (individual gem assignments not recorded on both builds)');
      old.splice(exact,1);
    }
    for (let i=0;i<Math.max(now.length,old.length);i+=1) {
      if ((!now[i]&&!a.complete)||(!old[i]&&!b.complete)) out.unknown.push((now[i]||old[i]).label);
      else {
        const before=old[i], after=now[i];
        const aLinks=links(after), bLinks=links(before);
        out.changed.push((before?core(before):'Not equipped')+' → '+(after?core(after):'Not equipped')+
          (aLinks!==bLinks?' (links: '+(bLinks.trim()||'none')+' → '+(aLinks.trim()||'none')+')':''));
      }
    }
  }
  return out;
}

// An absent or partial list does not mean every passive is shared. Keep only bounded IDs already in the selected tree.
function normalizeCoachWeaponSetNodes(value, ids) {
  if (!record(value) || ![1,2,3].every(set=>Object.hasOwn(value,set) && Array.isArray(value[set]) && value[set].length<=260)) return null;
  const normalized={};
  for (const set of [1,2,3]) {
    const rows=value[set].map(row=>typeof row==='string' || Number.isSafeInteger(row)?String(row):'');
    if (rows.some(row=>!/^\d{1,16}$/.test(row) || !ids.has(row) && !UNCOUNTED_PASSIVE_NODES.has(Number(row)))) return null;
    normalized[set]=[...new Set(rows.filter(row=>!UNCOUNTED_PASSIVE_NODES.has(Number(row))))].sort(compare);
  }
  return normalized;
}

function passiveShape(build) {
  const receipt=record(build?.passives)?build.passives:{};
  const ids=new Set(), names=new Set(), namesById=new Map();
  // Class starts and other free nodes are not in the saved point count, so they are left out of the IDs as well.
  const id = value => {
    if (/^\d{1,16}$/.test(String(value ?? '')) && !UNCOUNTED_PASSIVE_NODES.has(Number(value))) ids.add(String(value));
  };
  const node = v => {
    if (record(v)) {
      if (v.allocated===false) return;
      const nodeId=v.id ?? v.nodeId;
      id(nodeId);
      if (nameOf(v) && ids.has(String(nodeId))) namesById.set(String(nodeId),nameOf(v));
      if (/notable|keystone/i.test(v.type || '') || v.notable===true || !v.type) { const label=nameOf(v); if (label) names.add(label); }
    } else id(v);
  };
  for (const source of [build,receipt]) {
    for (const field of ['passiveNodes','nodeIds','unmatchedNodeIds','allocatedPassives','nodes']) {
      for (const row of array(source?.[field]).slice(0,1500)) node(row);
    }
    for (const row of array(source?.nodeRows).slice(0,1500)) {
      if (!Array.isArray(row)||row[4]===false) continue;
      for (const value of array(row[0]).slice(0,1500)) node({id:value,name:row[1],type:row[2]});
    }
    for (const row of array(source?.notableNames).slice(0,200)) {const name=nameOf(row); if (name) names.add(name);}
  }
  // XML snapshots often contain only allocated IDs. Prefer the build's own
  // labels and resolve missing notables against the bundled tree data.
  for (const id of ids) {
    if (namesById.has(id)) continue;
    const label=bundledNotable(id)?.name;
    if (label) {
      namesById.set(id,label);
      names.add(label);
    }
  }
  const labels = [...slotted(build).rows].filter(([key])=>listKind(key)!=='jewel').flatMap(([,v])=>itemShape(v.item).anoints);
  const count = [receipt.allocatedCount,receipt.totalAllocated,build?.passiveNodeCount].find(n=>Number.isSafeInteger(n)&&n>=0);
  const weaponSetNodes=normalizeCoachWeaponSetNodes(build?.weaponSetNodes ?? receipt.weaponSetNodes,ids);
  return {ids:[...ids].sort(compare),notables:sorted(names),anoints:sorted(labels),weaponSetNodes,namesById,
    count:count ?? (ids.size || null),
    complete:(count!==undefined ? count===ids.size : ids.size>0) && !receipt.truncated && !receipt.localSizeLimit && !build?.localSizeLimit?.omittedNodeIds?.length};
}

// A saved list explicitly selects snapshots, even if one has the active name.
// An unqualified reference to the current character still uses its live sheet.
function comparesTwoSaves(question,names,active) {
  if (names.length!==2) return false;
  const {text}=savedBuildReferences(question);
  const clause=maskSavedLabels(text,names);
  return (DIRECT_COMPARISON.test(clause) || savedQuestionPair(text,names)!=null) &&
    !savedComparisonParts(clause).some(part=>Number.isFinite(part.subjectStart)) &&
    !/\b(?:(?:my|our|this|current|active|equipped|live)\s+(?:(?:current|active|live)\s+)?(?:build|character|setup)|mine)\b/i.test(clause) &&
    (!active || !matchSavedBuildNames(clause,[active]).length ||
      pluralSavedTargets(comparisonText(text,names),names)?.length===2 || Boolean(savedQuestionPair(text,names)));
}

function savedStatsLine(name,build) {
  const stats=build?.stats?.stats ?? build?.stats ?? {};
  // XML exports may store a single hit in the primary field or alongside a zero DPS sentinel.
  const hitPrimary=stats.primaryMetricLabel==='Avg Hit';
  const hit=[hitPrimary && stats.combinedDps,stats.averageHit,stats.averageDamage].find(value=>Number.isFinite(value) && value>0);
  const dps=hitPrimary || hit && stats.combinedDps===0 ? null :
    [stats.combinedDps,stats.dps,stats.fullDps,stats.totalDps].find(value=>Number.isFinite(value) && value>0);
  const fields=[
    ['EHP','totalEhp','ehp'],['Life','life'],['ES','energyShield','es'],['Mana','mana'],['Spirit','spirit'],
    ['Armour','armour'],['Evasion','evasion'],['Block','blockChance'],
    ['Fire res','fireRes'],['Cold res','coldRes'],['Lightning res','lightningRes'],['Chaos res','chaosRes'],
    ['Str','str','strength'],['Dex','dex','dexterity'],['Int','int','intelligence'],
  ];
  const values=fields.flatMap(([label,...keys])=>{
    const value=keys.map(key=>stats[key]).find(Number.isFinite);
    return value===undefined ? [] : [label+' '+value+(/ res$|^Block$/.test(label)?'%':'')];
  });
  if (hit) values.unshift('Average hit '+hit+(dps?'':' (DPS unknown)'));
  if (dps) values.unshift('DPS '+dps);
  return name+': '+(values.join(', ') || 'no saved stats reported')+'.';
}

function diffBuildsForCoach(activeBuild, savedBuild, savedName, comparedName) {
  const label=quote(safeLabel(savedName) || safeLabel(savedBuild?.characterName) || 'the saved build');
  const {gear,flasks,statusIncomplete,mutationIncomplete}=diffGear(activeBuild,savedBuild);
  const active=passiveShape(activeBuild), saved=passiveShape(savedBuild);
  const hasThird=(build,passives)=>hasThirdWeaponSet({...build,passiveNodes:passives.ids});
  const skills=diffSkills(activeBuild,savedBuild,hasThird(activeBuild,active),hasThird(savedBuild,saved));
  const ids=listDiff(active.ids,saved.ids), notables=listDiff(active.notables,saved.notables), anoints=listDiff(active.anoints,saved.anoints);
  const complete=active.complete&&saved.complete;
  const weaponSetsKnown=complete && Boolean(active.weaponSetNodes && saved.weaponSetNodes);
  const setLabel=sets=>sets.length ? (sets.length>1?'Weapon Sets ':'Weapon Set ')+sets.map(set=>['','I','II','III'][set]).join(' and ') : 'all weapon sets';
  const assignments = side => {
    const rows=new Map();
    for (const set of [1,2,3]) for (const id of side.weaponSetNodes[set]) {
      if (!rows.has(id)) rows.set(id,[]);
      rows.get(id).push(set);
    }
    return rows;
  };
  const oldSets=weaponSetsKnown?assignments(saved):null, newSets=weaponSetsKnown?assignments(active):null;
  const weaponSetChanges=weaponSetsKnown?ids.shared.flatMap(id=>{
    const before=oldSets.get(id)||[], after=newSets.get(id)||[];
    if (before.join()===after.join()) return [];
    const name=active.namesById.get(id)||saved.namesById.get(id);
    return [ {id,name:name || null,before,after,label:(name?name+' ('+id+')':'Passive '+id)+': '+setLabel(before)+' → '+setLabel(after)} ];
  }):[];
  const passives={activeCount:active.count,savedCount:saved.count,sharedCount:ids.shared.length,
    addedCount:complete?ids.added.length:null,removedCount:complete?ids.removed.length:null,complete,notables,anoints,weaponSetsKnown,weaponSetChanges};
  const movedNames=new Set(weaponSetChanges.flatMap(row=>row.name?[norm(row.name)]:[]));
  const sharedWithoutMoves=weaponSetsKnown?ids.shared.length-weaponSetChanges.length:0;
  // A node can still be allocated and yet behave differently after a set change.
  const unchangedNotables=weaponSetsKnown && weaponSetChanges.every(row=>row.name) ?
    notables.shared.filter(name=>!movedNames.has(norm(name))) : [];
  const unchanged=[gear.unchanged.length?'gear: '+display(gear.unchanged,6):'',flasks.unchanged.length?'flasks: '+display(flasks.unchanged,6):'',
    skills.unchanged.length?'skills: '+display(skills.unchanged,6):'',sharedWithoutMoves?sharedWithoutMoves+' allocated passives with the same assignments':'',
    unchangedNotables.length?'notables: '+display(unchangedNotables):'',anoints.shared.length?'anoints: '+display(anoints.shared):''].filter(Boolean);
  const other=quote(safeLabel(comparedName));
  const direction=other ? label+' → '+other : 'saved → current';
  const lines=[other ? label+' vs '+other+' ('+direction+').' : 'Compared with '+label+' (saved → current, using the reported details).',
    savedStatsLine(label,savedBuild),savedStatsLine(other || 'Current',activeBuild)];
  if (statusIncomplete || mutationIncomplete || skills.gemSetsIncomplete)
    lines.push('Re-import the older build to compare '+[statusIncomplete?'modifier status':'',
      mutationIncomplete?'mutation status':'',
      skills.gemSetsIncomplete?'individual gem weapon-set assignments':''].filter(Boolean).join(' and ')+'.');
  if (skills.mainSkillChange) lines.push('Main skill: '+skills.mainSkillChange+'.');
  const extras=[];
  const fit=(line,budget)=>line.length<=budget?line:line.slice(0,Math.max(0,budget-1)).replace(/[\ud800-\udbff]$/,'')+'…';
  // Charms and jewels get lines of their own, so that a long list of other gear cannot hide them.
  const part=kind=>Object.fromEntries(['changed','unknown'].map(field=>[field,gear[field].filter(row=>listKind(norm(row.split(':')[0]))===kind)]));
  for (const [section,record,budget] of [
    ['Gear',part(''),900],['Charms',part('charm'),300],['Jewels',part('jewel'),350],['Flasks',flasks,350],['Skills',skills,1650],
  ]) {
    if (record.changed.length) {
      const count=Math.min(record.changed.length,section==='Skills'?12:5);
      const per=Math.floor((budget-46)/count);
      lines.push(section+': '+display(record.changed.slice(0,count).map(row=>fit(row,per)),count)+
        (record.changed.length>count ? ' (+'+(record.changed.length-count)+' more changes)' : '')+'.');
    }
    if (record.unknown.length) extras.push(section+' not fully reported: '+display(record.unknown,4)+'.');
  }
  if (weaponSetChanges.length) lines.push(fit('Weapon-set passive changes: '+display(weaponSetChanges.map(row=>row.label),4)+'.',300));
  else if (!weaponSetsKnown && (active.weaponSetNodes || saved.weaponSetNodes))
    extras.push('Weapon-set passive assignments were not reported in both builds.');
  lines.push('Allocated passives: '+(saved.count ?? 'unknown')+' → '+(active.count ?? 'unknown')+'; '+ids.shared.length+' shared'+
    (complete?' ('+ids.added.length+' added, '+ids.removed.length+' removed).':'; missing rows are not treated as removed.'));
  for (const [title,delta] of [['Notables',notables],['Anoints',anoints]]) {
    if (delta.added.length) extras.push(title+' found only in '+(other || 'the current details')+': '+display(delta.added)+'.');
    if (delta.removed.length) extras.push(title+' found only in '+(other ? label : 'the saved details')+': '+display(delta.removed)+'.');
  }
  const summary=lines.join('\n');
  const unchangedTitle='Unchanged from '+label+': ';
  const spare=4200-summary.length-1;
  const optional=[...extras,unchangedTitle+(unchanged.join('; ') || 'nothing could be confirmed from the available details')+'.'].join('\n');
  return {savedName:label,gear,flasks,skills,passives,unchanged,
    text:summary+(spare>0?'\n'+fit(optional,spare):'')};
}

function localOnlyResponse() {
  const answer='Kept local. Nothing was sent off your PC.';
  return {ok:true,localOnly:true,submitted:false,answer,reply:answer,modelLabel:'Local only',simRequests:[]};
}

module.exports = { missingSavedTarget, refusesOffPcData, localOnlyResponse, refusesAllSavedBuilds, needsSavedBuildCatalog, currentCoachBuildNames, excludedSavedBuilds, hasSavedBuildReferenceIntent, normalizeSavedBuildKey, normalizeCoachSavedIdentity, findMentionedSavedBuilds, comparesTwoSaves, diffBuildsForCoach, normalizeCoachWeaponSetNodes, normalizeCoachSavedSlot };

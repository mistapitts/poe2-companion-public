(function initBuildAdvisorModule() {
  const FOCUS_LABELS = {
    1: '1/7 · Max Damage',
    2: '2/7 · Heavy Damage',
    3: '3/7 · Damage-Leaning',
    4: '4/7 · Balanced',
    5: '5/7 · Defense-Leaning',
    6: '6/7 · Heavy Defense',
    7: '7/7 · Max Tankiness',
  };

  const OPTION_META = {
    A: { icon: '🏆', label: 'Option A · Single Big Upgrade' },
    B: { icon: '📦', label: 'Option B · Multi-Item Bundle' },
    C: { icon: '⏳', label: 'Option C · Save Up a Little More' },
    D: { icon: '💡', label: 'Option D · Smart Off-Guide / Value Pick' },
  };

  const EXPORTS_DIR_LABEL = 'Documents\\PoE2 Companion Exports';

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtNum(n) {
    return n != null && Number.isFinite(Number(n)) ? Math.round(Number(n)).toLocaleString() : '—';
  }

  function fmtDelta(val, suffix = '%') {
    const n = Number(val || 0);
    if (!Number.isFinite(n)) return `0${suffix}`;
    return `${n >= 0 ? '+' : ''}${Math.round(n * 10) / 10}${suffix}`;
  }

  function stripRawXml(build) {
    if (!build || typeof build !== 'object') return build;
    const copy = { ...build };
    delete copy.rawXml;
    return copy;
  }

  function eligibleBuildSkillLabels(sk,build) {
    if (!sk?.activeSkill || sk.pendingNoteOnly) return [];
    const third=build?.weaponSetCount===3 || build?.passiveNodes?.some?.(id=>String(id)==='50042');
    const slot=String(sk.slot || '').trim();
    const bound=/^weapon\s*[12]\s+set 3$/i.test(slot)?3:/^weapon\s*(?:[12]\s+swap|swap\s+[12])$/i.test(slot)?2:
      /^weapon\s*[12]$/i.test(slot)?1:null;
    const eligible=(row,set)=>row?.enabled!==false && row?.active!==false && row?.weaponSetActive!==false &&
      (Array.isArray(row?.weaponSets)?row.weaponSets.some(n=>Number(n)===set):
        ![1,2,3].includes(Number(row?.weaponSet)) || Number(row.weaponSet)===set);
    const nameOf=value=>typeof value==='string'?value.trim():String(value?.name || '').trim();
    const keyOf=value=>nameOf(value).normalize('NFKC').toLowerCase();
    const list=value=>Array.isArray(value)?value:[];
    const detailed=[sk.activeSkill,...list(sk.gems),...list(sk.otherActiveGems)].filter(row=>row && typeof row==='object');
    const primary=nameOf(sk.activeSkill), aliases=[...list(sk.triggeredSkills),...list(sk.otherActiveGems)];
    if (!primary || sk.activeSkill.isSupport===true) return [];
    return [...new Set((third?[1,2,3]:[1,2]).flatMap(set=>{
      if (bound && bound!==set || !eligible(sk,set)) return [];
      const available=value=>{
        if (!keyOf(value) || !eligible(value,set)) return false;
        const copies=detailed.filter(row=>keyOf(row)===keyOf(value) &&
          (!eligible(row,set) || Array.isArray(row.weaponSets) || row.weaponSet || row.slot ||
            row.enabled===true && list(sk.gems).includes(row)));
        return !copies.length || copies.some(row=>eligible(row,set));
      };
      if (!available(sk.activeSkill)) return [];
      const active=[...new Set(aliases.filter(available).map(nameOf))];
      return [active.length?primary+' → '+active.join(', '):primary,primary,...active];
    }))];
  }

  function buildPayloadForAi(build, playstyle) {
    const clean = stripRawXml(build);
    if (!clean || typeof clean !== 'object') return clean;
    // Do not carry a stale preference from the imported snapshot when the
    // current player's valid selection is empty.
    delete clean.selectedMainSkills;
    delete clean.selectedSkillGroups;
    const choices=(Array.isArray(build?.skills)?build.skills:[]).map(sk=>({
      index:Number(sk?.index ?? sk?.socketGroupIndex),
      names:eligibleBuildSkillLabels(sk,build).map(name=>name.toLowerCase()),
    })).filter(row=>row.names.length);
    const wanted=(Array.isArray(playstyle?.primarySkills)?playstyle.primarySkills:[])
      .filter(value=>typeof value==='string' && value.trim()).map(value=>value.trim());
    const primary=wanted.filter(value=>choices.some(row=>row.names.includes(value.toLowerCase())));
    const groups=(Array.isArray(playstyle?.selectedSkillGroups)?playstyle.selectedSkillGroups:[]).map(Number)
      .filter(id=>Number.isInteger(id) && id>0 && choices.some(row=>row.index===id &&
        (!wanted.length || primary.some(value=>row.names.includes(value.toLowerCase())))));
    if (primary.length) {
      clean.selectedMainSkills = [...primary];
      // Keep build.mainSkillName intact so deterministic gem checks stay accurate; summarizeBuildForAi prioritizes selectedMainSkills!
    }
    if (groups.length) {
      clean.selectedSkillGroups = [...groups];
    }
    return clean;
  }

  // Below 1 exalted, keep two significant digits so a real 0.02 ex price never reads as 0.
  function fmtPrice(n) {
    if (n >= 100) return String(Math.round(n));
    return String(Number(n >= 1 ? n.toFixed(2) : n.toPrecision(2)));
  }

  // divRate is the verified price of 1 Divine in exalted, or null when it is unknown.
  function formatExCost(ex, divRate = null) {
    const n = Number(ex);
    if (!Number.isFinite(n) || n <= 0) return 'Price n/a';
    const rate = Number(divRate);
    if (Number.isFinite(rate) && rate > 0 && n >= rate) {
      return `${fmtPrice(n / rate)} div (~${fmtPrice(n)} ex)`;
    }
    return `${fmtPrice(n)} ex`;
  }

  function createBuildAdvisor({ api, state, hubFetch, showToast, copyText, addMessageCopyButtons, renderCleanMarkdown,
    renderGroundingHtml = () => "", onSavedBuildLoaded = () => {}, resistanceAct = () => 0,
    localModelAvailable = () => true, savedLocalCatalog = () => null }) {
    const $ = (id) => document.getElementById(id);

    const staleGoalDismissed = new Set();
    let pendingStaleGoal = null;
    const localMechanicsKey = 'poe2_coach_local_mechanic_notes_v1';
    const coachText = (value,max) => typeof value==='string' ? value.replace(/[\u0000-\u001f\u007f-\u009f]/g,' ').trim().slice(0,max) : '';
    const coachChoice = (label,action) => {
      const button=document.createElement('button');
      button.type='button';
      button.className='btn btn-secondary btn-sm';
      button.textContent=label;
      button.addEventListener('click',event=>{ if(event.isTrusted===true) action(); });
      return button;
    };

    function renderStaleCoachGoal() {
      const panel=$('build-coach-stale-goal');
      if (!panel) return;
      const active=bState.build;
      const currentGoal=bState.memory?.coreProfile?.targetContent;
      const fromReply=pendingStaleGoal?.forChar===active?.characterName &&
        pendingStaleGoal?.forImportedAt===active?.importedAt && pendingStaleGoal?.currentGoal===currentGoal ? pendingStaleGoal : null;
      const nudge=fromReply || (active?.characterName && bState.memory ? {code:'STALE_CHARACTER_GOAL',
        forChar:active.characterName,forImportedAt:active.importedAt,currentGoal,level:active.level} : null);
      const fits=nudge && nudge.code==='STALE_CHARACTER_GOAL' && !active?.isReferenceBuild &&
        ['leveling','campaign'].includes(currentGoal) && Number.isSafeInteger(nudge.level) && nudge.level>=70 && nudge.level<=100;
      const key=fits ? JSON.stringify([nudge.forChar,nudge.forImportedAt,currentGoal]) : '';
      panel.classList.toggle('hidden',!fits||staleGoalDismissed.has(key));
      panel.textContent='';
      if (!fits||staleGoalDismissed.has(key)) return;
      const text=document.createElement('p');
      text.className='small';
      text.textContent='This level '+nudge.level+' character still has a leveling goal. What should Build Coach plan for now?';
      const choices=document.createElement('div');
      choices.className='form-actions';
      const apply=async value=>{
        if (nudge.forChar!==bState.build?.characterName ||
            nudge.forImportedAt!==bState.build?.importedAt || currentGoal!==bState.memory?.coreProfile?.targetContent || isCoachBusy()) return;
        for (const option of choices.children) option.disabled=true;
        try {
          const result=await persistMemoryPatch({goalUpdate:{coreProfilePatch:{targetContent:value},
            expected:goalMemorySnapshot(),source:'intake'}},nudge.forChar);
          if (nudge.forChar!==bState.build?.characterName || nudge.forImportedAt!==bState.build?.importedAt) return;
          if (result?.goalChange?.applied || result?.goalChange?.reason==='unchanged') {
            syncSavedGoalControls();
            bumpCalcRev();
            runLabAfterChange();
            showToast('Character goals','Saved your new goal.');
          } else showToast('Character goals','The saved goal did not change. Please try again.');
        } finally { renderCoachIntake(); }
      };
      choices.append(coachChoice('Mapping / Endgame',()=>apply('mapping')),coachChoice('Bossing',()=>apply('bossing')),
        coachChoice('Dismiss',()=>{
          if (staleGoalDismissed.size>=100) staleGoalDismissed.delete(staleGoalDismissed.values().next().value);
          staleGoalDismissed.add(key); renderStaleCoachGoal();
        }));
      panel.append(text,choices);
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

    // The renderer has no Node access. Keep these normalized names in sync with hub/skill-level-types.json.
    const coachSkillNames=new Set([
      "abyssal apparition|abyssal pact|acidic concoction|ancestral cry|ancestral spirits|ancestral warrior totem",
      "anchor drop|animus exchange|apocalypse|arc|arcane parry|arctic armour|arctic cyclone|arctic tomb",
      "armour breaker|armour piercing rounds|arohongui s bloodmoon|artillery ballista|azmerian swarms|azmerian wolf",
      "ball lightning|barrage|batwing brume|beetle swarm|bitter dead|blade of night|blade plunge",
      "blades of the blackguard|blazing glare|blazing vortex|bleeding concoction|blessing of lunaris|blink",
      "blood hunt|bloodied blade|bloodmoon crystals|bloodstalker|bone blast|bone cage|bone offering|boneshatter",
      "bonespear field|bonestorm|bow shot|briarpatch|bunkerbuster|buried blade|burning effigy|cackling companions",
      "candlemaker s incinerate|cast on minion death|chaos bolt|charged slash|charged staff|chayula s grasp",
      "cluster grenade|cluster trap|cobra lash|coiling bolts|comet|companion 0|conduit of the stormy seas|consecrate",
      "contagion|convalescence|covenant of beidat|covenant of ghorr|covenant of k tash|cross slash|crossbow shot",
      "crushing earth|crushing fear|cull the weak|curtain call|cyclone|dagger stab|dancing mirages|dark effigy",
      "dart traps|dead ringer|decompose|demon magus|despair|detonate dead|detonate living|detonating arrow|devour",
      "disengage|dominate|dreamer s path|duplicity|earthquake|earthrend|earthshatter|echoing strikes|eclipse",
      "electrocuting arrow|elemental expression|elemental storm|elemental sundering|elemental weakness",
      "ember fusillade|empower medallion|encase in jade|enervating nova|enfeeble|engage|entangle|escape shot",
      "essence drain|eternal march|eternal screams|ethereal knives|eviscerate|explosive concoction|explosive grenade",
      "explosive shot|explosive spear|explosive transmutation|exsanguinate|eye of winter|falling thunder",
      "fangs of agnar|fangs of frost|feast of flesh|fireball|firebolt|firestorm|flame wall|flameblast|flash grenade",
      "flesh chunks|flicker strike|forge hammer|forge of the molten one|fortifying cry|fragmentation rounds",
      "fragments of the past|freezing salvo|freezing shards|freezing trap|frost bomb|frost darts|frost wall",
      "frostbolt|frostflame|frostflame nova|frozen locus|fulminating concoction|fungal terrain|furious slam",
      "fury of the mountain|galvanic field|galvanic rounds|gas arrow|gas grenade|gathering storm|geyser|glacial bolt",
      "glacial cascade|glacial lance|gladiator s prowess|graven stakes|grenade|grim feast|grim pillars|guillotine",
      "haemorrhage|hailstorm rounds|hammer of the gods|hand of chayula|heart of ice|hexblast|high velocity rounds",
      "his foul emergence|his scattering calamity|his vile intrusion|his winnowing flame|hollow form|hollow shell",
      "holyflame link|honourbound blade|ice fragments|ice nova|ice shards|ice shot|ice strike|ice tipped arrows",
      "icestorm|impaling blade|incendiary shot|incinerate|inevitable agony|infernal step|intimidate|into the shadows",
      "karui standard|keeper of the flame|kelari s malediction|kelari the tainted sands|killing palm",
      "kinetic overload|leap slam|liberator s chariot|lightless stalker|lightning arrow|lightning bolt",
      "lightning conduit|lightning rod|lightning spear|lightning warp|living bomb|lunar assault|mace strike",
      "magma barrier|magnetic salvo|maligaro s extraction|mana battery|mana drain|mana tempest|manifest weapon",
      "mantra of destruction|maul|meditate|mist raven|molten blast|molten crash|molten forge|molten shower",
      "moment of vulnerability|mountain s wake|navira the last mirage|nightmare|oil barrage|oil grenade",
      "orb of storms|pain offering|parry|perfect draw|perfect squall|perfect strike|perforate|permafrost bolts",
      "pestilent volley|phantasmal arrow|pinnacle of power|plasma blast|poisonburst arrow|pounce|power siphon",
      "powered by verisium|primal strikes|profane ritual|quarterstaff strike|raging spirits|rain of arrows",
      "rain of steel|raise husk|raise shield|raise zombie|rake|rampage|rapid assault|rapid shot|ravenous swarm|reap",
      "redirection|reflection|refutation|rend|rending dash|repulsion|requiem|resonating shield|rhoa mount",
      "righteous descent|rite of restoration|rolling magma|rolling slam|runic reprieve|ruzhan the blazing sword",
      "sacrifice|sand blink|sand scour|sandblast|seething metal|shadow assault|shadow extraction|shadowstep",
      "shard of winter|shattering concoction|shattering palm|shield charge|shield throw|shield wall|shock and awe",
      "shockburst shards|shockchain arrow|shockwave totem|shred|shroud|siege ballista|siege cascade|siege of sands",
      "siege of time|sigil of power|siphoning strike|skeletal arsonist|skeletal brute|skeletal cleric",
      "skeletal frost mage|skeletal reaver|skeletal sniper|skeletal storm mage|skeletal warrior|skewer",
      "skittering stone|skyfall|slicing winds|snap|snipe|soaring midnight|solar orb|sorcery ward|soul crystal 0",
      "soul extraction|soul offering|soulrend|spark|spear of solaris|spear stab|spear throw|spearfield|spectre 0",
      "spell totem|spiral volley|spiralling conspiracy|spirit of ngamahu|spirit vessel|spirits of solerai",
      "staggering palm|stampede|starborn onslaught|storm caster|storm lance|storm wave|stormblast bolts",
      "stormcaller arrow|stormhunt|sulphite grenade|summon infernal hound|summon squire|sunder|supercharged slam",
      "supporting fire|sword slash|tame beast|tasalio s charge|tear through reality|temper weapon|tempest bell",
      "tempest flurry|tempest of the snowy peaks|temporal chains|temporal rift|the stars answer|thrashing vines",
      "thunderous impact|thunderous leap|thunderstorm|time freeze|time snap|tornado|tornado shot|toxic growth",
      "trail of caltrops|triskelion cascade|twister|unearth|unleash|vaal standard|valako s charge|vaulting impact",
      "verisium manifestations|vine arrow|viper strike|viper s bite|volatile dead|volcanic fissure|volcano",
      "voltaic grenade|vulnerability|wardbound minions|wave of frost|werewolf pack|whirling assault|whirling blades",
      "whirling slash|whirlwind lance|wild protector|wind blast|wind serpent s fury|wing blast|wither|wolf pack",
      "worldcutter",
    ].join('|').split('|'));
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

    const array = v => Array.isArray(v) ? v : [];
    const safeLabel = v => typeof v === 'string' && !/[\u0000-\u001f\u007f-\u009f\\]/.test(v) &&
      v.length <= 100 && !/^[a-z]:|^(?:file:|[~/])|\/$|\S\/|\/\S|%2f|%5c|<\/?[a-z!?]/i.test(v.trim()) &&
      !/(?:^|\/)\s*\.{1,2}\s*(?:\/|$)/.test(v) ? v.trim() : '';
    const words = v => v.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
    const buildWords=value=>value.match(/[\p{L}\p{N}]+|[\[\]]/gu) || [];
    const literalLabel=value=>value.normalize('NFKC').toLowerCase().replace(/[^\S\u0000]+/g,' ').trim();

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

    // Slim Mode defers the full status and engine refresh until Build Advisor opens.
    // Ask only needs the local catalog, and only for a possible saved comparison.
    async function ensureSavedBuildNames(question) {
      if (Array.isArray(bState.status?.savedBuilds) || !hasSavedBuildReferenceIntent(question)) return;
      const seq=statusReqSeq;
      try {
        const status=await api.pobGetStatus?.(getActiveCharHint());
        if (seq===statusReqSeq && Array.isArray(status?.savedBuilds)) bState.status=status;
      } catch { /* The catalog is unavailable. Never guess a saved name. */ }
    }

    function savedPairNames(question) {
      const names=findMentionedSavedBuilds(question,bState.status?.savedBuilds || [],
        {currentBuildNames:currentCoachBuildNames(bState.build)});
      return comparesTwoSaves(question,names,bState.build?.characterName) ? names : [];
    }

    // Keep unresolved names out of lookup hints. The Hub can report a
    // missing operand without receiving an active character or its history.
    function savedPairRequest(question) {
      const names=savedPairNames(question);
      if (names.length===2) return {names};
      const catalog=bState.status?.savedBuilds || [];
      if (!missingSavedTarget(question,catalog)) return null;
      return {names:findMentionedSavedBuilds(question,catalog),missing:true};
    }

    // Carry only the two catalog operands into a new turn. The original
    // question may contain unrelated instructions or consent to a web search.
    function savedPairClarification(original,reply) {
      const pair=savedPairNames(original);
      if (pair.length!==2) return '';
      const question='Compare my saved builds '+pair.join(' vs. ')+'.\nClarification: '+reply;
      return JSON.stringify(savedPairNames(question))===JSON.stringify(pair) ? question : '';
    }

    function savedCoachNameHints(question, build) {
      const names=Array.isArray(bState.status?.savedBuilds)?bState.status.savedBuilds.slice(0,200):[];
      return findMentionedSavedBuilds(question,names,{currentBuildNames:currentCoachBuildNames(build)}).slice(0,4);
    }

    function clippedCoachBugBundle(raw) {
      if (!raw || raw.schemaVersion!==1 || raw.kind!=='build_coach_bug_report') return null;
      const number=(value,min,max)=>Number.isSafeInteger(value)&&value>=min&&value<=max?value:undefined;
      const limit=(rows,n)=>Array.isArray(rows)?rows.slice(0,n):[];
      const character={};
      for (const k of ['level','str','dex','int']) {
        const value=number(raw.character?.[k],k==='level'?1:0,k==='level'?100:10000);
        if (value!==undefined) character[k]=value;
      }
      const allowedChecks=['unstructured_advice','gear_unverified','passives_unverified','net_swap_worse','net_swap_not_better',
        'gem_requirements_unknown','gem_attributes_unknown','gem_attribute_shortfall','gem_level_shortfall','gem_plan_unverified'];
      const checks=limit(raw.checks,16).flatMap(row=>{
        if (!allowedChecks.includes(row?.code)) return [];
        const check={code:row.code};
        if (['str','dex','int'].includes(row.attribute)) check.attribute=row.attribute;
        for (const [k,min,max] of [['targetLevel',1,40],['required',0,10000],['available',0,10000]]) {
          const value=number(row[k],min,max);
          if (value!==undefined) check[k]=value;
        }
        return [check];
      });
      const tools=['get_character_stats','get_equipped_gear','get_skills_and_spirit','get_allocated_passives','get_saved_build_section',
        'run_pob_query','run_pob_whatif','run_synergy_scan'];
      const lookups=limit(raw.lookups,12).filter(row=>tools.includes(row?.tool)&&['returned','unavailable','unknown'].includes(row?.status))
        .map(row=>({tool:row.tool,status:row.status}));
      const changes=limit(raw.changes,24).filter(row=>['gem_level','gear_swap','passive_add','passive_remove'].includes(row?.kind))
        .map(row=>({kind:row.kind,...(row.kind==='gem_level'&&number(row.level,1,40)?{level:row.level}:{})}));
      return {schemaVersion:1,kind:'build_coach_bug_report',character,checks,lookups,changes,
        ...(['solo','council','direct_simple','moderate_build','nuanced_council'].includes(raw.actualExecutionMode)?{actualExecutionMode:raw.actualExecutionMode}:{})};
    }

    // Carry only the allowlisted warning codes and numeric facts, never raw warning or model text.
    function coachVerificationEvidence(...responses) {
      const bundle=responses.map(row=>clippedCoachBugBundle(row?.coachBugBundle)).find(Boolean);
      const seen=new Map();
      for (const row of responses) {
        const checks=clippedCoachBugBundle({schemaVersion:1,kind:'build_coach_bug_report',
          checks:Array.isArray(row?.verificationWarnings)?row.verificationWarnings:[]})?.checks || [];
        if (row?.verificationWarnings?.length && !checks.length) checks.push({code:'unstructured_advice'});
        for (const check of [...checks,...(clippedCoachBugBundle(row?.coachBugBundle)?.checks || [])]) seen.set(JSON.stringify(check),check);
      }
      const rank=code=>({gem_level_shortfall:0,gem_attribute_shortfall:0,net_swap_worse:1,net_swap_not_better:2,gem_requirements_unknown:3,gem_attributes_unknown:4})[code] ?? 5;
      const checks=[...seen.values()].sort((a,b)=>rank(a.code)-rank(b.code)).slice(0,16);
      const coachBugBundle=bundle || checks.length
        ? {...(bundle || {schemaVersion:1,kind:'build_coach_bug_report',character:{},lookups:[],changes:[]}),checks}
        : null;
      const verificationPreview=checks.length
        ? coachWarningPreview(responses.find(row=>typeof row?.verificationPreview==='string' && row.verificationPreview)?.verificationPreview,checks)
        : '';
      return {verificationWarnings:checks,coachBugBundle,verificationPreview};
    }

    function fallbackCoachResponse(previous,next) {
      // The calculation response can request another round, but cannot relabel the written answer.
      const {actualExecutionMode,nuanceDetected,councilRan,councilUsed,actualModelLabel,modelLabel,coachQuestion}=previous;
      return {...next,answer:previous.answer,
        recommendationSummary:previous.recommendationSummary,
        recommendationBlocked:previous.recommendationBlocked===true || next.recommendationBlocked===true,
        measuredCoachCharacterLevel:next.measuredCoachCharacterLevel ?? previous.measuredCoachCharacterLevel,
        staleCharacterGoal:next.measuredCoachCharacterLevel!==undefined ? next.staleCharacterGoal : next.staleCharacterGoal ?? previous.staleCharacterGoal,
        actualExecutionMode,nuanceDetected,councilRan,councilUsed,actualModelLabel,modelLabel,coachQuestion,
        ...coachVerificationEvidence(previous,next)};
    }

    function showCoachMechanicNotesIn(list) {
      list.textContent='';
      try {
        const rows=JSON.parse(localStorage.getItem(localMechanicsKey) || '[]');
        if (!Array.isArray(rows)) return;
        for (const row of rows.slice(0,40).reverse()) {
          if (row?.verifiedScope!=='local_player_note') continue;
          const title=coachText(row.topic,90), body=coachText(row.observation,360);
          if (!title || !body) continue;
          const entry=document.createElement('li');
          entry.textContent=title+': '+body;
          list.append(entry);
        }
      } catch { /* corrupted storage is not displayed or overwritten */ }
    }

    // Deliberately outside chat messages, history, model context and reports.
    // Loopback is only the Hub address; it is not an on-device model guarantee.
    function renderLocalCoachMechanics(thread) {
      if (!thread) return;
      thread.querySelector?.('.coach-pc-mechanics')?.remove();
      const list=document.createElement('ul');
      list.className='small';
      showCoachMechanicNotesIn(list);
      if (!list.children.length) return;
      const details=document.createElement('details');
      details.className='coach-pc-mechanics coach-stale-goal';
      const label=document.createElement('summary');
      label.textContent='Player-observed mechanic notes (this PC only)';
      const explanation=document.createElement('p');
      explanation.className='small muted';
      explanation.textContent='These are your in-game observations, not official rules. They are not sent to AI or included in reports.';
      details.append(label,explanation,list);
      thread.prepend(details);
    }

    function saveCoachMechanicOnThisPc(topic,observation) {
      topic=coachText(topic,90); observation=coachText(observation,360);
      if (!topic || !observation) return false;
      try {
        const value=localStorage.getItem(localMechanicsKey);
        const notes=value===null ? [] : JSON.parse(value);
        if (!Array.isArray(notes) || notes.length>40) return false;
        const key=topic.toLowerCase();
        const found=notes.findIndex(row=>row?.verifiedScope==='local_player_note' && String(row.topic).toLowerCase()===key);
        const entry={topic,observation,verifiedScope:'local_player_note'};
        if (found>=0) notes[found]=entry;
        else if (notes.length<40) notes.push(entry);
        else return false;
        localStorage.setItem(localMechanicsKey,JSON.stringify(notes));
        return true;
      } catch { return false; }
    }

    // The open character owns the chat thread, not a comparison's habits.
    // Recheck the catalog so a renamed or missing save cannot redirect a note.
    function comparisonHabitTarget(message,reason) {
      const names=savedPairNames(message.savedPairQuestion);
      if (names.length!==2 || message.savedPairNames &&
          JSON.stringify(message.savedPairNames)!==JSON.stringify(names)) return '';
      const matched=matchSavedBuildNames(reason,names,true);
      return matched.length===1 ? matched[0] : '';
    }

    function showCoachCorrection(button, message) {
      if (!message || message.role!=='assistant' || message.pendingLocalAgent) return;
      const panel=button.closest('.coach-msg')?.querySelector('.coach-correction-panel');
      if (!panel) return;
      const show=panel.classList.contains('hidden');
      panel.classList.toggle('hidden',!show);
      button.setAttribute('aria-expanded',String(show));
      panel.textContent='';
      if (!show) return;

      const heading=document.createElement('strong');
      heading.textContent='What should Build Coach remember or fix?';
      const options=document.createElement('div');
      options.className='form-actions';
      const fields=document.createElement('div');
      fields.className='coach-correction-fields';
      const note=document.createElement('p');
      note.className='small';
      note.setAttribute('role','status');
      const input=(label,kind,length)=>{
        const wrap=document.createElement('label');
        const caption=document.createElement('span');
        caption.textContent=label;
        const el=document.createElement(kind);
        if (kind==='input') el.type='text';
        el.maxLength=length;
        if (kind==='textarea') el.rows=3;
        wrap.append(caption,el); fields.append(wrap);
        return el;
      };
      const markActiveOption = (activeBtn) => {
        for (const btn of options.children) {
          btn.classList.toggle('btn-primary', btn === activeBtn);
          btn.classList.toggle('btn-secondary', btn !== activeBtn);
        }
      };
      const comparison=Boolean(message.savedPairQuestion);
      const optHabit = coachChoice('Remember my playstyle (this character)',()=>{
          markActiveOption(optHabit);
          fields.textContent=''; note.textContent='';
          if (comparison) note.textContent='Name exactly one of the two saved builds in your note.';
          const text=input('What do you do in play?', 'textarea',320);
          const tag=input('Related skill or notable (optional)', 'input',90);
          const kind=document.createElement('select');
          kind.setAttribute('aria-label','Kind of related choice');
          for (const [value,label] of [['skill','Skill'],['passive','Notable']]) {
            const choice=document.createElement('option');
            choice.value=value; choice.textContent=label; kind.append(choice);
          }
          fields.append(kind);
          const save=coachChoice('Save for this character',async()=>{
            const mismatch=!comparison && findAnswerMismatch(message);
            if (mismatch || !comparison && bState.build?.isReferenceBuild || isCoachBusy()) {
              note.textContent=mismatch || 'Wait for the current reply or open your own character.'; return;
            }
            const reason=coachText(text.value,320);
            if (reason.length<3) { note.textContent='Write a short note about what you do in play.'; return; }
            const target=comparison && comparisonHabitTarget(message,reason);
            if (comparison && !target) {
              note.textContent='Nothing was saved. Name exactly one of the two compared builds and check that it is still saved.'; return;
            }
            const linked=coachText(tag.value,90);
            const entityKind=linked?kind.value:'playstyle';
            // Sent as separate fields: the player's own words may contain "because".
            const playerNote={entityKind,entityName:linked,rationale:reason,...(!linked?{untagged:true}:{})};
            const command=window.POE2_COACH_HABITS?.operationFromPlayerNote?.(playerNote);
            const entityName=command?.entityName;
            if (!command || (linked && entityName!==linked)) { note.textContent='Use a simple skill or notable name and a short plain-text note.'; return; }
            save.disabled=true;
            try {
              const patch={habitNoteOps:{playerNote}};
              const saved=target && target!==bState.build?.characterName
                ? await api.pobSaveMemory(target,patch)
                : await persistMemoryPatch(patch,target || message.forChar);
              const applied=saved && saved.ok!==false && Array.isArray(saved.habitNotes) && saved.habitNotes.some(row=>
                row?.entityKind===entityKind && row.entityName===entityName && row.rationale===reason && row.status==='active');
              note.textContent=applied?'Saved for '+(target || 'this character')+'. Build Coach can use it next time.':'The note was not saved. Try again.';
            } catch { note.textContent='The note was not saved. Try again.'; }
            finally {save.disabled=false;}
          });
          fields.append(save); text.focus?.();
        });
      const optMech = coachChoice('Note a game mechanic I verified (this PC only)',()=>{
          markActiveOption(optMech);
          fields.textContent='';
          note.textContent='This stays on this PC and appears above Build Coach chat. It is not sent to AI and does not change the game rules.';
          const topic=input('What mechanic did you check?', 'input',90);
          const observation=input('What happened in the game?', 'textarea',360);
          const localList=document.createElement('ul');
          localList.className='coach-local-mechanic-list small';
          localList.setAttribute('aria-label','Notes stored on this PC');
          fields.append(coachChoice('Save on this PC',()=>{
            const saved=saveCoachMechanicOnThisPc(topic.value,observation.value);
            note.textContent=saved ? 'Saved on this PC. It was not sent anywhere.' :
              'Enter a mechanic and what you saw. Check that local storage is available.';
            if (saved) {
              showCoachMechanicNotesIn(localList);
              renderLocalCoachMechanics($('build-coach-thread'));
            }
          }),localList);
          showCoachMechanicNotesIn(localList);
          topic.focus?.();
        });
      const optBug = coachChoice('Flag wrong advice (save redacted report)',()=>{
          markActiveOption(optBug);
          fields.textContent='';
          const bundle=clippedCoachBugBundle(message.coachBugBundle);
          if (!bundle) { note.textContent='No redacted report is available for this older reply.'; return; }
          note.textContent='The report includes only basic numbers and check results. It does not include names, chat, items or account details.';
          fields.append(coachChoice('Copy redacted report',async()=>{
            try {
              const copied=await copyText?.(JSON.stringify(bundle,null,2));
              if (copied===false || !copyText) throw new Error('Copy unavailable');
              note.textContent='Redacted report copied. Nothing was uploaded.';
            } catch { note.textContent='Could not copy the report. Please try again.'; }
          }));
        });
      options.append(optHabit, optMech, optBug);
      panel.append(heading,options,fields,note);
      options.querySelector?.('button')?.focus?.();
    }

    function createDefaultPlaystyle() {
      return {
        waystoneTier: 'auto',
        farmingGoal: 'balanced',
        buttonComfort: 'medium',
        tradeMode: 'both',
        sliderMode: 'auto',
        focusTick: 4,
        maxSupportTier: 0,
        manualBuffsUsed: {},
        deathPattern: '',
        primarySkills: [],
        selectedSkillGroups: [],
        selectedSkillEntries: [],
      };
    }

    const bState = {
      status: null,
      engineStatus: null,
      build: null,
      analysis: null,
      memory: null,
      scenarios: null,
      pobLab: null,
      emotionPrices: null,
      activeSubTab: 'lab', // Default: 1. PoB2 Lab -> 2. Upgrade Shopper -> 3. Build Coach
      targetBuildInput: '',
      targetBuildLabel: '',
      aiPlan: null,
      aiModelLabel: '',
      aiSources: [],
      aiSearchEntryPoint: null,
      bundleSimB: null,
      unsavedChats: new Map(), // per character: the messages its chat shows although they are not on disk
      shopperSimActive: false,
      shopperSimProgress: null,
      planSkillMismatchNotice: '',
      planOutdatedCharNotice: '',
      planTargetInput: '',
      targetChangedNotice: false,
      planQueueWarning: '',
      labOpenSections: (() => {
        const defaults = { mech: true, supports: true, passives: true, anoints: false, weights: false, jewels: false };
        try {
          const saved = JSON.parse(localStorage.getItem('poe2_lab_open_sections') || 'null');
          if (saved && typeof saved === 'object') return { ...defaults, ...saved };
        } catch { /* ignore */ }
        return defaults;
      })(),
      playstyle: createDefaultPlaystyle(),
      budget: '1-5 div',
      customBudgetAmount: '',
      customBudgetCurrency: 'ex',
      activeLabSkillGroup: null,
      attachments: [], // Removable chips for Build Coach
      loadingLab: false,
      loadingPlan: false,
      loadingPlanStage: '',
      loadingPlanStartedAt: 0,
      loadingPlanBudget: '',
      loadingChat: false,
      loadingGoal: false,
      goalResult: null,
      labLastRefreshedAt: null,
      labDeferredUntilTown: false,
      freshnessConfirmedAt: 0,
      tradeBrowserLabel: 'Default Browser',
      exportSelections: {
        passives: new Map(),
        supports: new Map(),
        ascendancy: new Map(),
        respecs: new Map(),
        anoints: new Map(),
        items: new Map(),
      },
      supportGemCatalog: new Map(),
      exportingBuild: false,
    };

    let statusReqSeq = 0;
    let savedBuildLoadSeq = 0;
    let importSessionGen = 0;
    // Goes up whenever the build, the main skills, the level or a setting that PoB2 uses changes. Every calculated
    // result carries the `calcRev` it was made for, so an outdated one can be marked on screen and is never sent on.
    let calcRev = 0;
    let calcRevLevel = 0;
    let calcRevScenario = '';
    let adviceRev = 0;
    let shopperSimRunId = 0;
    let listingsBeingChecked = new Set();
    let checksBeforeNewPlan = { wereRunning: false, rev: 0 };
    let shopperRunGen = 0;
    let shopperElapsedTimer = null;
    let goalRunSeq = 0;
    const buildRequests = new Map();
    let labFinishWaiters = [];
    let memorySaveSeq = 0;
    let memorySaveAppliedSeq = 0;
    let intakeFormCharacter = null;
    let intakeEditing = false;
    let intakeEditExpected = null;
    let intakeSavingCharacter = null;
    let goalUndo = null;
    let goalUndoBusy = false;
    let dreamSaveInFlight = false;
    let clearChatInFlight = false;
    let unansweredQuestion = null; // shown in the chat already, saved only together with its answer
    let activeLabExplicitRefresh = false;
    let pendingLabExplicitRefresh = false;
    let pendingLabAnointRefresh = false;
    let isLastZoneSafe = null; // what the main process said about the zone last entered
    let buildTabOpened = false;
    let renderedSupportKeys = new Set();

    const slimModeEnabled = () => Boolean(state.clientConfig?.slimMode);
    const shopperPrimaryBatchSize = () => slimModeEnabled() ? 1 : 3;
    const shopperMoreBatchSize = () => slimModeEnabled() ? 3 : 10;

    // Shopper, Quick Help and coach requests only make sense for the build they were started with. Aborting
    // them also closes the connection, which is how the hub knows to stop its Trade searches and AI calls.
    async function fetchForLoadedBuild(path, opts = {}) {
      const ctrl = new AbortController();
      buildRequests.set(ctrl, path);
      try {
        return await hubFetch(path, { ...opts, signal: ctrl.signal });
      } finally {
        buildRequests.delete(ctrl);
      }
    }

    // Never append a raw provider payload to the saved answer. Classify the
    // failure locally into a fixed message, keeping useful diagnostics without
    // copying echoed prompts, URLs, credentials, or provider response bodies.
    function coachFollowupFailureMessage(error) {
      const detail=String(error?.message || '').slice(0,500);
      const code=String(error?.code || '').slice(0,80);
      const status=Number(error?.status);
      if (/\boverload(?:ed)?\b/i.test(detail+' '+code)) return 'the AI provider is overloaded';
      if (status===429 || /\b(?:rate[-_\s]+limit(?:ed)?|too many requests|quota)\b/i.test(detail+' '+code))
        return 'the AI provider reached a rate or quota limit';
      if (status===408 || status===504 || /\b(?:timed?[-_\s]*out|deadline exceeded)\b/i.test(detail+' '+code))
        return 'the AI provider timed out';
      if (status===401 || status===403 || /\b(?:unauthori[sz]ed|authentication failed|invalid api key)\b/i.test(detail+' '+code))
        return 'the AI provider rejected the connection credentials';
      if (status===503 || /\b(?:unavailable|temporarily down)\b/i.test(detail+' '+code))
        return 'the AI provider is temporarily unavailable';
      if (status===404 || /\b(?:model not found|unknown model|model_not_found)\b/i.test(detail+' '+code))
        return 'the selected AI model or endpoint was not found';
      if (Number.isInteger(status) && status>=400 && status<=599)
        return 'the AI provider returned HTTP '+status;
      return 'the AI did not finish the follow-up';
    }

    function abortBuildRequests(...paths) {
      for (const [ctrl, path] of buildRequests) {
        if (paths.includes(path)) ctrl.abort();
      }
    }

    function stopShopperElapsedTimer() {
      if (shopperElapsedTimer) {
        clearInterval(shopperElapsedTimer);
        shopperElapsedTimer = null;
      }
    }

    function syncShopperGeneratingUi() {
      const running = Boolean(bState.loadingPlan);
      const elapsedSec = running && bState.loadingPlanStartedAt
        ? Math.max(0, Math.floor((Date.now() - bState.loadingPlanStartedAt) / 1000))
        : 0;
      const stageIsLab = bState.loadingPlanStage === 'lab';
      const budgetTag = bState.loadingPlanBudget || getEffectiveBudget();
      const shortText = stageIsLab
        ? `Finishing PoB2 Math… (${elapsedSec}s)`
        : `Generating Plan… (${elapsedSec}s)`;
      const longText = stageIsLab
        ? `Finishing local PoB2 math before shopping… (${elapsedSec}s)`
        : `Searching Trade & Generating Plan for ${budgetTag}… (${elapsedSec}s)`;

      const genBtn = $('build-generate-btn');
      if (genBtn) {
        genBtn.classList.toggle('btn-generating', running);
        genBtn.disabled = running;
        if (running) {
          genBtn.setAttribute('aria-busy', 'true');
          genBtn.innerHTML = `<span class="btn-spinner" aria-hidden="true"></span><span>${esc(shortText)}</span>`;
          genBtn.title = 'Upgrade Shopper is actively running — please wait for Options A/B/C/D to finish.';
        } else {
          genBtn.removeAttribute('aria-busy');
          genBtn.textContent = '✨ Shop & Generate Plan';
          genBtn.title = '';
        }
      }

      $('build-cancel-plan-btn')?.classList.toggle('hidden', !running);

      const launchBtn = $('build-shopper-launch-btn');
      if (launchBtn) {
        launchBtn.classList.toggle('btn-generating', running);
        launchBtn.disabled = running;
        if (running) {
          launchBtn.setAttribute('aria-busy', 'true');
          launchBtn.innerHTML = `<span class="btn-spinner" aria-hidden="true"></span><span>${esc(longText)}</span>`;
        } else {
          launchBtn.removeAttribute('aria-busy');
          launchBtn.textContent = `✨ Shop & Generate Plan (${getEffectiveBudget()})`;
        }
      }

      const retryBtn = $('build-shopper-retry-btn');
      if (retryBtn) {
        retryBtn.classList.toggle('btn-generating', running);
        retryBtn.disabled = running;
        if (running) {
          retryBtn.setAttribute('aria-busy', 'true');
          retryBtn.innerHTML = `<span class="btn-spinner" aria-hidden="true"></span><span>Retrying… (${elapsedSec}s)</span>`;
        } else {
          retryBtn.removeAttribute('aria-busy');
          retryBtn.textContent = '↻ Retry Plan';
        }
      }

      const banner = $('shopper-generating-banner');
      if (banner) {
        if (running) {
          banner.classList.remove('hidden');
          let textSpan = banner.querySelector?.('#shopper-generating-banner-text');
          if (!textSpan || !banner.querySelector?.('#build-shopper-cancel-btn')) {
            banner.innerHTML = `<span class="btn-spinner" aria-hidden="true"></span><span><strong>Upgrade Shopper Running:</strong> <span id="shopper-generating-banner-text"></span></span><button type="button" id="build-shopper-cancel-btn" class="btn btn-secondary btn-sm" style="margin-left:auto;">⏹ Cancel</button>`;
            banner.querySelector?.('#build-shopper-cancel-btn')?.addEventListener('click', handleCancelShopper);
            textSpan = banner.querySelector?.('#shopper-generating-banner-text');
          }
          if (textSpan) textSpan.textContent = longText;
        } else {
          banner.classList.add('hidden');
          banner.textContent = '';
        }
      }
    }

    function clearQuickHelp() {
      goalRunSeq += 1;
      abortBuildRequests('/api/build/goal-triage');
      bState.loadingGoal = false;
      bState.goalResult = null;
      $('build-goal-result')?.classList.add('hidden');
    }

    function cancelActiveShopperUi() {
      shopperRunGen += 1;
      abortBuildRequests('/api/build/advise', '/api/trade/fetch-more');
      stopListingChecks();
      bState.loadingPlan = false;
      bState.loadingPlanStage = '';
      bState.loadingPlanStartedAt = 0;
      bState.loadingPlanBudget = '';
      stopShopperElapsedTimer();
      syncShopperGeneratingUi();
      $('build-advisor-status')?.classList.add('hidden');
    }

    function handleCancelShopper() {
      cancelActiveShopperUi();
      updateMainSkillGate();
      returnToShownPlan();
      const st = $('build-advisor-status');
      if (st) {
        st.textContent = 'Upgrade Shopper cancelled.';
        st.classList.remove('hidden');
      }
      showToast('Upgrade Shopper cancelled.', 'No new plan was made. Any plan you already had is still here.');
    }

    /** Another build takes over: whatever was asked for the one before it ends here. */
    function stopRequestsForBuild() {
      unansweredQuestion = null;
      bState.labLastRefreshedAt = null;
      if ($('build-pob-progress')) $('build-pob-progress').textContent = '';
      const stopped = [bState.loadingPlan && 'Upgrade Shopper', bState.loadingGoal && 'Quick Help'].filter(Boolean).join(' and ');
      cancelActiveShopperUi();
      clearQuickHelp();
      abortBuildRequests('/api/build/chat');
      if (stopped) showToast(`${stopped} Stopped`, 'Your character or build changed before the answer was ready. Ask again for the build that is open now.');
    }

    function logBuildAction(action, detail = null) {
      try {
        api?.logAction?.('build', action, detail);
      } catch {
        // ignore
      }
    }

    function resolveLabFinishWaiters(result = { status: 'completed' }) {
      if (!labFinishWaiters.length) return;
      const waiters = labFinishWaiters;
      labFinishWaiters = [];
      for (const fn of waiters) {
        try { fn(result); } catch { /* ignore */ }
      }
    }

    function waitForActiveLabFinish(maxMs = 12000) {
      if (!bState.loadingLab) return Promise.resolve({ status: 'idle' });
      return new Promise((resolve) => {
        let done = false;
        const finish = (res) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          const idx = labFinishWaiters.indexOf(finish);
          if (idx >= 0) labFinishWaiters.splice(idx, 1);
          resolve(res || { status: 'completed' });
        };
        const timer = setTimeout(() => finish({ status: 'timedOut' }), maxMs);
        labFinishWaiters.push(finish);
      });
    }

    // The numbers of all Option B items together, on the plan's badge and for Build Coach.
    function showBundleResult(sim) {
      bState.bundleSimB = sim;
      const slot = $('shopper-bundle-sim-slot');
      if (slot) slot.innerHTML = renderBundleBadgeHtml();
    }

    const isCurrent = (result) => Boolean(result) && result.calcRev === calcRev;
    const getCurrentLab = () => (isCurrent(bState.pobLab) ? bState.pobLab : null);

    const OUTDATED_WHY = 'Calculated before your last change of build, skills, level or settings';
    const OUTDATED_PILL = `<span class="pob-delta-pill warn" title="${OUTDATED_WHY}">⚠ Outdated</span>`;

    /** The shown plan for the hub, without calculations that no longer fit the build. */
    function getPlanForAi() {
      const plan = bState.aiPlan;
      if (!plan) return null;
      const withCurrentCheck = (l) => {
        if (!l || isCurrent(l)) return l;
        const { pobSim, pobSimError, ...rest } = l;
        return rest;
      };
      const shoppingOptions = Object.fromEntries(Object.entries(plan.shoppingOptions || {}).map(([key, opt]) => [key, Array.isArray(opt?.items)
        ? { ...opt, items: opt.items.map((it) => (Array.isArray(it?.liveListings) ? { ...it, liveListings: it.liveListings.map(withCurrentCheck) } : it)) }
        : opt]));
      return { ...plan, shoppingOptions, staleAfterBuildUpdate: Boolean(bState.shopperPlanStale || plan.staleAfterBuildUpdate) };
    }

    function stopListingChecks() {
      shopperSimRunId += 1;
      bState.shopperSimActive = false;
      bState.shopperSimProgress = null;
      listingsBeingChecked = new Set();
      updateShopperProgressDom();
    }

    function bumpCalcRev() {
      calcRev += 1;
      calcRevLevel = getPobCharLevel();
      calcRevScenario = getScenarioKey();
      adviceRev += 1;
      stopListingChecks();
      if (slimModeEnabled()) bState.pobLab = null;
      if (bState.build) {
        renderSnapshotNumbers();
        renderLabView();
        renderInstantAnalysisAndPlan();
        renderCoachChips();
      }
      renderGoalQuickResult();
      return calcRev;
    }

    function localTimestamp(value) {
      const date = new Date(value);
      return date.toDateString() === new Date().toDateString() ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : date.toLocaleString();
    }

    const eligibleSkillLabels=sk=>eligibleBuildSkillLabels(sk,bState.build);

    function getEnabledSkillGroups() {
      return (bState.build?.skills || []).filter(sk=>eligibleSkillLabels(sk).length);
    }

    function skillMatchesName(sk, targetName) {
      const t = String(targetName || '').trim().toLowerCase();
      if (!t || !sk) return false;
      return eligibleSkillLabels(sk).some(name=>name.toLowerCase()===t);
    }

    /** Two groups of the same skill need their number in PoB2 to be told apart. */
    function getGroupLabel(name, groupIndex) {
      const isAmbiguous = Number(groupIndex) > 0 && getEnabledSkillGroups().filter((sk) => skillMatchesName(sk, name)).length > 1;
      return isAmbiguous ? `${name} (group ${groupIndex})` : name;
    }

    /** Selected supports of a skill that is no longer checked must not be exported or asked about. */
    function pruneSupportSelections() {
      const selected = getResolvedSelectedSkillEntries();
      for (const [key, { targetSkill, targetSkillGroupIndex }] of [...bState.exportSelections.supports]) {
        const isSelected = selected.some((sk) => (targetSkillGroupIndex ? Number(sk.index) === targetSkillGroupIndex : skillMatchesName(sk, targetSkill)));
        if (targetSkill && !isSelected) bState.exportSelections.supports.delete(key);
      }
      updateAllExportButtons();
    }

    function getResolvedSelectedSkillEntries() {
      const enabled = getEnabledSkillGroups();
      if (!enabled.length) return [];
      const byIndex = new Map(enabled.map((sk) => [Number(sk.index), sk]));
      const out = [];
      const seen = new Set();

      // 1. Prefer { index, name } pairs: keep index ONLY if that slot still holds the same skill; else re-match by name!
      const storedEntries = Array.isArray(bState.playstyle?.selectedSkillEntries)
        ? bState.playstyle.selectedSkillEntries
        : [];
      for (const ent of storedEntries) {
        if (!ent || typeof ent !== 'object') continue;
        const idx = Number(ent.index);
        const expectedName = String(ent.name || '').trim();
        const atIdx = byIndex.get(idx);
        if (atIdx && !seen.has(idx) && (!expectedName || skillMatchesName(atIdx, expectedName))) {
          seen.add(idx);
          out.push(atIdx);
        } else if (expectedName) {
          const moved = enabled.find((sk) => !seen.has(Number(sk.index)) && skillMatchesName(sk, expectedName));
          if (moved) {
            seen.add(Number(moved.index));
            out.push(moved);
          }
        }
        if (out.length >= 4) return out;
      }

      // 2. Fallback for older saved memory with primarySkills + selectedSkillGroups
      if (!out.length && Array.isArray(bState.playstyle?.primarySkills) && bState.playstyle.primarySkills.length) {
        const storedGroups = Array.isArray(bState.playstyle?.selectedSkillGroups) ? bState.playstyle.selectedSkillGroups : [];
        bState.playstyle.primarySkills.forEach((rawName, pos) => {
          if (out.length >= 4) return;
          const idxHint = Number(storedGroups[pos]);
          const atIdx = byIndex.get(idxHint);
          if (atIdx && !seen.has(idxHint) && skillMatchesName(atIdx, rawName)) {
            seen.add(idxHint);
            out.push(atIdx);
            return;
          }
          const byName = enabled.find((sk) => !seen.has(Number(sk.index)) && skillMatchesName(sk, rawName));
          if (byName) {
            seen.add(Number(byName.index));
            out.push(byName);
          }
        });
      }
      return out;
    }

    function getResolvedSelectedSkillGroups() {
      return getResolvedSelectedSkillEntries()
        .filter((sk) => !sk.pendingNoteOnly)
        .map((sk) => Number(sk.index))
        .filter((n) => Number.isInteger(n) && n > 0);
    }

    function getResolvedSelectedSkillLabels() {
      return getResolvedSelectedSkillEntries()
        .map(sk=>eligibleSkillLabels(sk)[0] || '')
        .filter(Boolean);
    }

    function hasSelectedMainSkills() {
      return Boolean(bState.build && getResolvedSelectedSkillGroups().length > 0);
    }

    function prunePlaystyleSkillSelectionForCurrentBuild() {
      const entries = getResolvedSelectedSkillEntries();
      bState.playstyle.selectedSkillEntries = entries.map((sk) => ({
        index: Number(sk.index),
        name: sk.displayLabel || sk.activeSkill?.name || '',
      }));
      bState.playstyle.selectedSkillGroups = entries.map((sk) => Number(sk.index));
      bState.playstyle.primarySkills = entries.map((sk) => sk.displayLabel || sk.activeSkill?.name || '').filter(Boolean);
      bState.activeLabSkillGroup = entries[0] ? Number(entries[0].index) : null;
    }

    function focusMainSkillPicker() {
      const strip = $('build-skills-strip');
      const det = strip?.closest('details');
      if (det) det.open = true;
      if (strip) {
        strip.scrollIntoView({ behavior: 'smooth', block: 'center' });
        strip.classList.remove('skill-picker-highlight');
        void strip.offsetWidth;
        strip.classList.add('skill-picker-highlight');
        setTimeout(() => strip.classList.remove('skill-picker-highlight'), 2400);
      }
    }

    function requireMainSkillSelected(actionDesc = 'use this tool') {
      if (!bState.build) {
        showToast('Import Character First', 'Click "Import / Update (PoB2)" to import your character first.');
        return false;
      }
      if (!hasSelectedMainSkills()) {
        focusMainSkillPicker();
        showToast(
          'Select Your Main Damage Skill(s) First',
          `Check at least 1 skill under "Character Snapshot → 💎 Main Damage Skill(s)" on the left panel before you ${actionDesc}.`
        );
        return false;
      }
      return true;
    }

    function updateMainSkillGate() {
      hideActiveGemTooltip();
      const locked = Boolean(bState.build && !hasSelectedMainSkills());
      // Main Damage Skill selection ONLY gates automated zero-LLM calculators (Shopper, PoB2 Lab, Quick Help).
      // Build Coach works freely anytime and auto-detects the player's actual damage skills!
      const selectors = [
        '#build-generate-btn',
        '#build-shopper-launch-btn',
        '.build-goal-quick-btn',
        '#build-lab-refresh-btn',
        '#build-lab-anoint-refresh-btn',
      ];
      document.querySelectorAll(selectors.join(', ')).forEach((el) => {
        el.classList.toggle('skill-gate-locked', locked);
        if (locked) {
          el.setAttribute('aria-disabled', 'true');
          el.dataset.skillLock = '1';
        } else {
          el.removeAttribute('aria-disabled');
          delete el.dataset.skillLock;
        }
      });
    }

    function getExportSelectionCount() {
      const s = bState.exportSelections;
      return s.passives.size + s.supports.size + s.ascendancy.size + s.respecs.size + s.anoints.size + s.items.size;
    }

    /** The selected rows of one kind. A note with numbers from an outdated Lab is left out. */
    function getSelectedRows(kind) {
      return [...bState.exportSelections[kind].values()]
        .map((sel) => ({ ...sel, note: kind === 'items' || isCurrent(sel) ? sel.note : '' }));
    }

    function clearExportSelections() {
      bState.exportSelections.passives.clear();
      bState.exportSelections.supports.clear();
      bState.exportSelections.ascendancy.clear();
      bState.exportSelections.respecs.clear();
      bState.exportSelections.anoints.clear();
      bState.exportSelections.items.clear();
    }

    function updateAllExportButtons() {
      const count = getExportSelectionCount();
      document.querySelectorAll('.build-export-open-btn').forEach((btn) => {
        btn.textContent = count > 0 ? `📌 Export to Build (${count})` : '📌 Export to Build';
      });
      document.querySelectorAll('.build-coach-selected-btn').forEach((btn) => {
        btn.textContent = count > 0 ? `💬 Ask Build Coach (${count})` : '💬 Ask Build Coach';
      });
    }

    function sendSelectedToBuildCoach() {
      if (!bState.build) {
        showToast('Import Character First', 'Click "Import / Update (PoB2)" to import your character first.');
        return;
      }
      const total = getExportSelectionCount();
      if (!total) {
        showToast('Select Items First', 'Check the boxes next to any gems, passives, anoints, or upgrades you want, then click Ask Build Coach!');
        return;
      }
      const typeLabels = { supports: 'Support Gem', passives: 'Passive', respecs: 'Respec', ascendancy: 'Ascendancy', anoints: 'Anoint', items: 'Upgrade' };
      for (const [kind, type] of Object.entries(typeLabels)) {
        for (const sel of getSelectedRows(kind)) {
          attachChipToCoach({
            type,
            label: sel.name || type,
            detail: sel.note,
            slot: sel.slot,
            targetSkill: sel.targetSkill,
            socketGroupIndex: sel.targetSkillGroupIndex,
            calcRev: kind === 'items' ? undefined : sel.calcRev,
          }, { jumpToCoach: false });
        }
      }
      switchSubTab('coach');
      renderCoachChips();
      $('build-ask-input')?.focus();
      showToast('Attached to Build Coach', `Added ${total} selected item${total === 1 ? '' : 's'} — ask your question or click Compare Attached!`);
    }

    function wireExportCheckboxes(rootEl) {
      if (!rootEl) return;
      const storeRow = (chk, map, key) => {
        const kind = chk.dataset.expKind;
        // The skill a support goes to can be changed in the export window.
        const chosenTarget = map.get(key) || {
          targetSkill: chk.dataset.expTargetSkill || '',
          targetSkillGroupIndex: Number(chk.dataset.expTargetGroupIndex) || undefined,
        };
        map.set(key, {
          name: chk.dataset.expName || key,
          title: chk.dataset.expName || key,
          nodeId: chk.dataset.expNodeId ? Number(chk.dataset.expNodeId) : undefined,
          slot: chk.dataset.expSlot || '',
          targetSkill: chosenTarget.targetSkill,
          targetSkillGroupIndex: chosenTarget.targetSkillGroupIndex,
          ...(kind === 'supports' ? {
            tier: Number(chk.dataset.expTier || 0),
            lineage: chk.dataset.expLineage === '1',
            replaces: chk.dataset.expReplaces || '',
            calculatedForGroup: Number(chk.dataset.expTargetGroupIndex) || undefined,
          } : {}),
          note: chk.dataset.expNote || '',
          calcRev: kind === 'items' ? undefined : bState.pobLab?.calcRev,
        });
      };
      rootEl.querySelectorAll('.export-select-chk').forEach((chk) => {
        const kind = chk.dataset.expKind;
        const key = chk.dataset.expKey || '';
        const map = bState.exportSelections[kind];
        if (!map || !key) return;
        // A checked row that is drawn again may show new numbers.
        if (chk.checked) storeRow(chk, map, key);
        chk.addEventListener('change', () => {
          if (chk.checked) storeRow(chk, map, key);
          else map.delete(key);
          document.querySelectorAll('.export-select-chk').forEach((other) => {
            if (other !== chk && other.dataset.expKind === kind && other.dataset.expKey === key) {
              other.checked = chk.checked;
            }
          });
          updateAllExportButtons();
          const drawer = $('build-export-drawer');
          if (drawer && !drawer.classList.contains('hidden')) openBuildPlannerExportDrawer();
        });
      });
      rootEl.querySelectorAll('.build-export-open-btn').forEach((btn) => {
        btn.addEventListener('click', () => openBuildPlannerExportDrawer());
      });
      rootEl.querySelectorAll('.build-coach-selected-btn').forEach((btn) => {
        btn.addEventListener('click', () => sendSelectedToBuildCoach());
      });
      updateAllExportButtons();
    }

    let drawerRequest = 0;
    let drawerNeedsRefresh = false;
    let drawerResult = null;
    const selectionKey = () => JSON.stringify(Object.values(bState.exportSelections).map((map) => [...map]));
    function clearDrawerResult() {
      drawerResult = null;
      if ($('build-exp-status')) $('build-exp-status').textContent = '';
      $('build-exp-skipped')?.classList.add('hidden');
    }
    async function openBuildPlannerExportDrawer(afterSave = false) {
      if (bState.exportingBuild) {
        drawerNeedsRefresh = true;
        return;
      }
      drawerNeedsRefresh = false;
      const request = ++drawerRequest;
      const drawer = $('build-export-drawer');
      if (!drawer) return;
      if (!bState.build?.rawXml) {
        showToast('Import Build First', 'Click "Update Character Sheet (Opens PoB)" once so PoE2 Companion can export a valid .build file.');
        return;
      }
      const s = bState.exportSelections;
      const drawerChar = bState.build.characterName;
      const updating = !drawer.classList.contains('hidden');
      if (!updating || drawerResult?.character !== drawerChar) drawerResult = null;
      const requestedSelection = selectionKey();
      const total = getExportSelectionCount();
      const summaryBits = [];
      if (s.passives.size) summaryBits.push(`${s.passives.size} Passive${s.passives.size === 1 ? '' : 's'}`);
      if (s.ascendancy.size) summaryBits.push(`${s.ascendancy.size} Ascendancy`);
      if (s.supports.size) {
        const supPreview = Array.from(s.supports.values())
          .slice(0, 3)
          .map((x) => (x.targetSkill ? `${x.name} → ${getGroupLabel(x.targetSkill, x.targetSkillGroupIndex)}` : x.name))
          .join(', ');
        summaryBits.push(`${s.supports.size} Support${s.supports.size === 1 ? '' : 's'} (${supPreview}${s.supports.size > 3 ? '…' : ''})`);
      }
      if (s.respecs.size) summaryBits.push(`${s.respecs.size} Respec${s.respecs.size === 1 ? '' : 's'}`);
      if (s.anoints.size) summaryBits.push(`${s.anoints.size} Anoint${s.anoints.size === 1 ? '' : 's'}`);
      if (s.items.size) summaryBits.push(`${s.items.size} Gear Target${s.items.size === 1 ? '' : 's'}`);

      let existingFiles = [];
      if (api.pobListBuildPlannerFiles) {
        try {
          const res = await api.pobListBuildPlannerFiles();
          existingFiles = Array.isArray(res?.files) ? res.files : [];
        } catch {
          existingFiles = [];
        }
        if (request !== drawerRequest || !bState.build?.rawXml || bState.build.characterName !== drawerChar) return;
      }

      const activeSkillGroups = (bState.build?.skills || [])
        .filter((sk) => sk && sk.enabled !== false && sk.activeSkill && !sk.pendingNoteOnly)
        .map((sk) => ({
          index: Number.isInteger(Number(sk.index)) && Number(sk.index) > 0 ? Number(sk.index) : null,
          name: sk.activeSkill.name,
          label: sk.displayLabel || sk.activeSkill.name,
        }));
      const selectedIndex = getResolvedSelectedSkillGroups()[0] || Number(bState.build?.mainSocketGroup);
      const primaryDefaultGroup = activeSkillGroups.find((g) => g.index === selectedIndex)
        || activeSkillGroups.find((g) => g.label === (bState.playstyle.primarySkills && bState.playstyle.primarySkills[0]) || g.name === (bState.playstyle.primarySkills && bState.playstyle.primarySkills[0]))
        || activeSkillGroups[0]
        || null;
      const primaryDefaultSkill = primaryDefaultGroup?.label
        || (bState.playstyle.primarySkills && bState.playstyle.primarySkills[0])
        || bState.build?.mainSkillName
        || 'Main Skill';
      const supportMapHtml = s.supports.size > 0 && activeSkillGroups.length > 0
        ? `
          <div class="build-exp-support-map">
            <div class="small gold-text"><strong>Choose which active skill each selected Support Gem applies to:</strong></div>
            ${Array.from(s.supports.entries()).map(([k, sup]) => {
              const matchedGrp = (Number.isInteger(Number(sup.targetSkillGroupIndex))
                ? activeSkillGroups.find((g) => g.index === Number(sup.targetSkillGroupIndex))
                : null)
                || activeSkillGroups.find((g) => g.label === sup.targetSkill || g.name === sup.targetSkill)
                || primaryDefaultGroup;
              const curTargetLabel = matchedGrp ? matchedGrp.label : (sup.targetSkill || primaryDefaultSkill);
              const curTargetIdx = matchedGrp?.index ?? (Number.isInteger(Number(sup.targetSkillGroupIndex)) ? Number(sup.targetSkillGroupIndex) : undefined);
              sup.targetSkill = curTargetLabel;
              sup.targetSkillGroupIndex = curTargetIdx;
              return `
                <div class="build-exp-support-row">
                  <span>💎 <strong>${esc(sup.name)}</strong> →</span>
                  <select class="build-exp-sup-target-select" data-sup-key="${esc(k)}">
                    ${activeSkillGroups.map((grp) => {
                      const val = grp.index != null ? `${grp.index}::${grp.label}` : `::${grp.label}`;
                      const isSel = (curTargetIdx != null && grp.index === curTargetIdx) || (curTargetIdx == null && grp.label === curTargetLabel);
                      return `<option value="${esc(val)}" ${isSel ? 'selected' : ''}>${esc(getGroupLabel(grp.label, grp.index))}</option>`;
                    }).join('')}
                  </select>
                </div>
              `;
            }).join('')}
          </div>
        `
        : '';

      const defaultName = `PoE2 Companion - ${bState.build.characterName || 'Exile'}`;
      if (updating && drawer.classList.contains('hidden')) return;
      const draft = updating && {
        name: $('build-exp-new-name')?.value,
        target: $('build-exp-existing-select')?.value,
        merge: drawer.querySelector('input[name="build-exp-mode"]:checked')?.value === 'merge',
      };
      drawer.classList.remove('hidden');
      drawer.innerHTML = `
        <div class="build-section-head">
          <div class="small">
            <strong class="gold-text">📌 Export to a PoE 2 .build File</strong>
            <span class="pill" style="margin-left:6px;">${total > 0 ? esc(summaryBits.join(' · ')) : 'Current Character Only (check items below to add recommendations)'}</span>
          </div>
          <div class="form-actions">
            ${total > 0 ? '<button id="build-exp-clear-btn" class="btn btn-secondary btn-sm">Clear Selection</button>' : ''}
            <button id="build-exp-close-btn" class="icon-btn small-close" title="Close">✕</button>
          </div>
        </div>
        ${supportMapHtml}
        <div class="form-row" style="margin-top:6px;gap:10px;align-items:center;flex-wrap:wrap;">
          <label class="checkbox-inline small" style="margin:0;">
            <input type="radio" name="build-exp-mode" value="new" checked />
            <span>Create New .build File</span>
          </label>
          <label class="checkbox-inline small" style="margin:0;">
            <input type="radio" name="build-exp-mode" value="merge" ${existingFiles.length ? '' : 'disabled'} />
            <span>Add to Existing .build File ${existingFiles.length ? `(${existingFiles.length} found)` : `(none in ${EXPORTS_DIR_LABEL} yet)`}</span>
          </label>
        </div>
        <div id="build-exp-new-row" class="form-row" style="margin-top:6px;">
          <input id="build-exp-new-name" type="text" value="${esc(defaultName)}" placeholder="Build name..." style="flex:1;" />
        </div>
        <div id="build-exp-merge-row" class="form-row hidden" style="margin-top:6px;">
          <select id="build-exp-existing-select" style="flex:1;">
            ${existingFiles.map((f) => `<option value="${esc(f.fileName)}">${esc(f.displayName)} (${esc(f.fileName)})</option>`).join('')}
          </select>
        </div>
        <div class="form-actions" style="margin-top:8px;align-items:center;">
          <button id="build-exp-save-btn" class="btn btn-primary btn-sm">💾 Save .build File</button>
          <button id="build-exp-open-dir-btn" class="btn btn-secondary btn-sm">📂 Open Exports Folder</button>
          <span id="build-exp-status" class="muted small">Saves to <strong>${esc(EXPORTS_DIR_LABEL)}</strong>. To use it in game, copy the file into PoE 2's BuildPlanner folder or import it there.</span>
        </div>
        <div id="build-exp-skipped" class="shopper-notice-bar hidden"></div>
      `;

      const result = drawerResult;
      const changed = result && result.selection !== requestedSelection;
      // Check only after the file list wins its race. Keep failure feedback and
      // the last receipt after Clear, but never label a new selection as saved.
      if (changed && (!afterSave || (total && result.saved))) clearDrawerResult();
      else if (result) {
        $('build-exp-status').textContent = (changed ? 'Previous export — ' : '') + result.status;
        $('build-exp-skipped').innerHTML = result.skipped;
        $('build-exp-skipped').classList.toggle('hidden', !result.skipped);
      }
      drawer.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

      drawer.querySelectorAll('.build-exp-sup-target-select').forEach((sel) => {
        sel.addEventListener('change', () => {
          clearDrawerResult();
          const sup = s.supports.get(sel.dataset.supKey || '');
          if (sup) {
            const rawVal = String(sel.value || '');
            const sepIdx = rawVal.indexOf('::');
            if (sepIdx >= 0) {
              const idxPart = Number(rawVal.slice(0, sepIdx));
              const lblPart = rawVal.slice(sepIdx + 2);
              sup.targetSkillGroupIndex = Number.isInteger(idxPart) && idxPart > 0 ? idxPart : undefined;
              sup.targetSkill = lblPart || primaryDefaultSkill;
            } else {
              sup.targetSkill = rawVal || primaryDefaultSkill;
            }
          }
        });
      });
      let destinationRevision = 0;
      const changeDestination = () => { destinationRevision++; clearDrawerResult(); };
      $('build-exp-existing-select')?.addEventListener('change', changeDestination);
      $('build-exp-new-name')?.addEventListener('input', changeDestination);
      drawer.querySelectorAll('input[name="build-exp-mode"]').forEach((r) => {
        r.addEventListener('change', () => {
          changeDestination();
          const isMerge = r.value === 'merge' && r.checked;
          $('build-exp-new-row')?.classList.toggle('hidden', isMerge);
          $('build-exp-merge-row')?.classList.toggle('hidden', !isMerge);
        });
      });
      if (draft) {
        $('build-exp-new-name').value = draft.name ?? defaultName;
        if (existingFiles.some((f) => f.fileName === draft.target)) {
          $('build-exp-existing-select').value = draft.target;
          if (draft.merge) {
            for (const radio of drawer.querySelectorAll('input[name="build-exp-mode"]')) radio.checked = radio.value === 'merge';
            $('build-exp-new-row').classList.add('hidden');
            $('build-exp-merge-row').classList.remove('hidden');
          }
        }
      }
      $('build-exp-close-btn')?.addEventListener('click', () => { ++drawerRequest; drawer.classList.add('hidden'); });
      $('build-exp-clear-btn')?.addEventListener('click', () => {
        clearExportSelections();
        document.querySelectorAll('.export-select-chk').forEach((c) => { c.checked = false; });
        updateAllExportButtons();
        openBuildPlannerExportDrawer();
      });
      $('build-exp-open-dir-btn')?.addEventListener('click', () => api.pobOpenBuildPlannerDir?.());
      $('build-exp-save-btn')?.addEventListener('click', async () => {
        if (bState.exportingBuild || !api.pobExportBuildPlanner) return;
        const mode = drawer.querySelector('input[name="build-exp-mode"]:checked')?.value === 'merge' ? 'merge' : 'new';
        const buildName = $('build-exp-new-name')?.value.trim() || defaultName;
        const targetFileName = $('build-exp-existing-select')?.value || '';
        const statusEl = $('build-exp-status');
        const skippedEl = $('build-exp-skipped');
        if (!bState.build?.rawXml || bState.build.characterName !== drawerChar) {
          drawer.classList.add('hidden');
          return;
        }
        ++drawerRequest; // Invalidate pending file lists so they cannot detach the save result.
        drawerResult = null;
        const selection = selectionKey();
        const savingDestination = destinationRevision;
        let saved = false;
        bState.exportingBuild = true;
        $('build-exp-save-btn').disabled = true;
        skippedEl?.classList.add('hidden');
        if (statusEl) statusEl.textContent = '⚙️ Generating PoE 2 .build file via local PoB2...';
        try {
          const res = await api.pobExportBuildPlanner({
            characterName: bState.build.characterName,
            rawXml: bState.build.rawXml,
            mode,
            buildName,
            targetFileName,
            selectedPassives: getSelectedRows('passives'),
            selectedAscendancy: getSelectedRows('ascendancy'),
            // The numbers and the support to take out are those of the skill the row was calculated for, not of another one chosen here.
            selectedSupports: getSelectedRows('supports').map(({ calculatedForGroup, replaces, ...sel }) => (
              sel.targetSkillGroupIndex === calculatedForGroup
                ? { ...sel, replaces }
                : { ...sel, replaces: '', note: `Not calculated for ${getGroupLabel(sel.targetSkill, sel.targetSkillGroupIndex)}. ${sel.note}` })),
            selectedItems: getSelectedRows('items'),
            selectedRespecs: getSelectedRows('respecs').map(({ nodeId, name }) => ({ id: nodeId, name })),
            selectedAnoints: getSelectedRows('anoints').map(({ name }) => ({ name })),
          });
          if (res?.ok) {
            saved = true;
            const c = res.counts || {};
            const dirLabel = res.dirLabel || EXPORTS_DIR_LABEL;
            const amount = (field) => Number(c[field] ?? res[field] ?? 0);
            const extras = [
              amount('removedPassives') && `-${amount('removedPassives')} passives`,
              amount('addedAnoints') && `+${amount('addedAnoints')} anoints`,
            ].filter(Boolean).map((part) => `, ${part}`).join('');
            const skippedSupports = Array.isArray(res.skippedSupportDetails) ? res.skippedSupportDetails : [];
            const skipped = [
              ...skippedSupports,
              ...(Array.isArray(res.notAdded) ? res.notAdded : []).filter((n) => !skippedSupports.some((sk) => sk?.name === n?.name && sk?.reason === n?.reason)),
            ];
            const onlySupports = skipped.length === skippedSupports.length;
            const skippedCount = onlySupports ? Math.max(skipped.length, amount('skippedSupports')) : skipped.length;
            const skippedWhat = `${skippedCount} ${onlySupports ? 'support' : 'selection'}${skippedCount === 1 ? '' : 's'}`;
            const msg = `✓ Saved ${res.fileName} in ${dirLabel} (+${c.addedPassives || 0} passives, +${c.addedSupports || 0} supports, +${c.addedItems || 0} gear notes${extras}). To use it in game, copy it into PoE 2's BuildPlanner folder or import it there.`;
            if (statusEl) statusEl.textContent = msg;
            if (skippedEl && skippedCount) {
              skippedEl.innerHTML = `<strong>⚠ ${skippedWhat} not added:</strong>${skipped.map((sk) => `<div>• ${esc(sk?.name || 'Selection')}${sk?.targetSkill ? ` → ${esc(sk.targetSkill)}` : ''}${sk?.reason ? `: ${esc(sk.reason)}` : ''}</div>`).join('')}`;
              skippedEl.classList.remove('hidden');
            }
            showToast(
              skippedCount ? `.build File Saved — ${skippedCount} ${onlySupports ? 'Support' : 'Selection'}${skippedCount === 1 ? '' : 's'} Not Added` : '.build File Saved',
              `${res.fileName} is in ${dirLabel}.`
            );
          } else {
            if (statusEl) statusEl.textContent = `Export failed: ${res?.error || 'Unknown error'}`;
          }
        } catch (err) {
          if (statusEl) statusEl.textContent = `Export failed: ${err.message}`;
        } finally {
          bState.exportingBuild = false;
          if (!drawer.classList.contains('hidden') && bState.build?.characterName === drawerChar) {
            if (savingDestination !== destinationRevision) clearDrawerResult();
            else drawerResult = {
              character: drawerChar, selection, saved,
              status: statusEl?.textContent || '',
              skipped: skippedEl && !skippedEl.classList.contains('hidden') ? skippedEl.innerHTML : '',
            };
            if (drawerNeedsRefresh || selection !== selectionKey()) await openBuildPlannerExportDrawer(true);
          }
          if ($('build-exp-save-btn')) $('build-exp-save-btn').disabled = false;
        }
      });
    }

    function isInCombatZone() {
      if (!state.currentZone) return false;
      return !(isLastZoneSafe ?? (state.currentZoneGuide?.isTown || /\bhideout\b/i.test(state.currentZone)));
    }

    function formatShortTimeAgo(iso) {
      if (!iso) return 'Not refreshed yet';
      const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
      if (diffSec < 60) return 'just now';
      const min = Math.floor(diffSec / 60);
      if (min < 60) return `${min}m ago`;
      const hr = Math.floor(min / 60);
      if (hr < 24) return `${hr}h ago`;
      return new Date(iso).toLocaleDateString();
    }

    function formatEtaSeconds() {
      const ms = Number(state.clientConfig?.pobLastRunMs || 7000);
      const sec = Math.max(2, Math.min(45, Math.round(ms / 1000)));
      return `~${sec}s`;
    }

    async function refreshTradeBrowserLabel() {
      if (!api.getTradeBrowsers) return;
      try {
        const info = await api.getTradeBrowsers();
        if (info?.resolvedLabel) bState.tradeBrowserLabel = info.resolvedLabel;
      } catch {
        // ignore
      }
    }

    async function openTradeListing(url) {
      if (!url) return { ok: false, error: 'Missing trade URL' };
      try {
        if (api.openTradeUrl) {
          const res = await api.openTradeUrl(url);
          if (res?.superseded || res?.ok === false) return res;
          return { ok: true };
        }
        if (api.openExternal) {
          const res = await api.openExternal(url);
          if (res?.superseded || res?.ok === false) return res;
          return { ok: true };
        }
        return { ok: false, error: 'Browser opener unavailable' };
      } catch (err) {
        return { ok: false, error: err?.message || 'Could not open trade URL' };
      }
    }

    function getActiveCharHint() {
      return state.autoCharacter?.name || state.clientConfig?.playerName || '';
    }

    function isSameCharName(a, b) {
      const name = String(a || '').trim().toLowerCase();
      return Boolean(name) && name === String(b || '').trim().toLowerCase();
    }

    // After a disconnect the last seen name stays on screen, but it no longer proves who is playing,
    // so it must not hold back an import for another character.
    function getConfirmedCharName() {
      return state.autoCharacterUnverified ? '' : String(state.autoCharacter?.name || '').trim();
    }

    // The log follows whoever is playing; the loaded build may belong to somebody else.
    function getLiveCharForBuild() {
      return isSameCharName(state.autoCharacter?.name, bState.build?.characterName) ? state.autoCharacter : null;
    }

    function getLiveCharLevel() {
      return Number(getLiveCharForBuild()?.level || 0) || undefined;
    }

    function getBuildCharLevel() {
      return getLiveCharLevel() || Number(bState.build?.level || 0);
    }

    // PoB2 calculates with the live level, but never with less than the level of the import.
    function getPobCharLevel() {
      return Math.max(getLiveCharLevel() || 0, Number(bState.build?.level || 0));
    }

    /** "Auto" is balanced, whatever the slider was set to before. */
    function getEffectiveFocusTick(ps = bState.playstyle) {
      return ps.sliderMode === 'manual' ? Number(ps.focusTick) || 4 : 4;
    }

    /** The playstyle with everything the hub needs to follow the player's goals. */
    function getPlaystyleForAi() {
      const { economyMode, mustKeep, avoidThings, plannedGoal, playstyleFeel } = bState.memory?.coreProfile || {};
      return {
        ...bState.playstyle,
        primarySkills: getResolvedSelectedSkillLabels(),
        selectedSkillGroups: getResolvedSelectedSkillGroups(),
        selectedSkillEntries: getResolvedSelectedSkillEntries().map(sk=>({index:sk.index,name:eligibleSkillLabels(sk)[0]})),
        focusTick: getEffectiveFocusTick(),
        waystoneTier: getEffectiveWaystoneTier(),
        economyMode, mustKeep, avoidThings, plannedGoal, playstyleFeel,
      };
    }

    function getCurrentLeague() {
      return state.hubSettings?.poe2League || 'Conquerors of Wraeclast';
    }

    const isAmount = (value) => Number(value) > 0 && Number.isFinite(Number(value));
    const hasValidBudget = () => bState.budget !== 'custom' || isAmount(bState.customBudgetAmount);

    function getEffectiveBudget() {
      if (bState.budget === 'custom') {
        return hasValidBudget() ? `${Number(bState.customBudgetAmount)} ${bState.customBudgetCurrency || 'ex'}` : 'no budget set';
      }
      return bState.budget || '1-5 div';
    }

    let activeGemTooltipCloser = null;
    let activeSkillLockTipCloser = null;
    function hideActiveGemTooltip() {
      if (typeof activeGemTooltipCloser === 'function') activeGemTooltipCloser();
      if (typeof activeSkillLockTipCloser === 'function') activeSkillLockTipCloser();
    }

    function switchSubTab(sub) {
      hideActiveGemTooltip();
      const next = ['lab', 'shopper', 'buffs', 'coach'].includes(sub) ? sub : 'lab';
      bState.activeSubTab = next;
      document.querySelectorAll('.build-subtab-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.bsub === next);
      });
      ['lab', 'shopper', 'buffs', 'coach'].forEach((id) => {
        $(`build-sub-${id}`)?.classList.toggle('hidden', id !== next);
      });
      if (next === 'coach') {
        renderCoachIntake();
        renderCoachFreshnessBanner();
        renderCoachChips();
        renderCoachThread({ force: true });
      }
    }

    function updateChipBadge() {
      const badge = $('build-coach-chip-count');
      if (!badge) return;
      const n = bState.attachments.length;
      badge.textContent = String(n);
      badge.classList.toggle('hidden', n === 0);
    }

    const isOutdatedChip = (chip) => chip.calcRev !== undefined && !isCurrent(chip);

    // `calcRev` is set when `detail` holds calculated numbers.
    function attachChipToCoach(chip, { jumpToCoach = true } = {}) {
      if (!chip || !chip.label) return;
      const key = [chip.type || 'item', chip.targetSkill, chip.socketGroupIndex, chip.label].map((part) => part || '').join(':').toLowerCase();
      const sameName = bState.attachments.filter((c) => c.key === key);
      // Two items can share a name: a crafted item before and after, or two rolls of one unique.
      const known = sameName.find((c) => !c.itemText || !chip.itemText || c.itemText === chip.itemText);
      const attached = known || {
        key,
        id: `ch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        type: chip.type || 'Item',
        label: `${chip.label}${chip.targetSkill ? ` (${getGroupLabel(chip.targetSkill, chip.socketGroupIndex)})` : ''}${sameName.length ? ` (${sameName.length + 1})` : ''}`,
        targetSkill: chip.targetSkill || '',
        socketGroupIndex: chip.socketGroupIndex,
      };
      Object.assign(attached, {
        slot: chip.slot || attached.slot || '',
        itemText: chip.itemText || attached.itemText || '',
        ...(chip.detail || !known ? { detail: chip.detail || '', calcRev: chip.calcRev } : {}),
      });
      if (!known) bState.attachments.push(attached);
      updateChipBadge();
      renderCoachChips();
      if (jumpToCoach) {
        switchSubTab('coach');
        const input = $('build-ask-input');
        if (input) {
          input.focus();
          input.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }
    }

    async function persistMemoryPatch(patch = {}, expectedCharacter = bState.build?.characterName) {
      if (!expectedCharacter || bState.build?.characterName !== expectedCharacter || !api.pobSaveMemory) return false;
      const loadSeq = savedBuildLoadSeq;
      const saveSeq = ++memorySaveSeq;
      const unsaved = bState.memory ? bState.unsavedChats?.get(expectedCharacter) : undefined;
      const chatToo = unsaved && !Object.hasOwn(patch, 'chatMessages') ? {
        chatMessages: bState.memory.chatMessages.filter((m) => m !== unansweredQuestion),
        expectedChatClearGen: Number(bState.memory.chatClearGen || 0),
      } : {};
      // This save writes or clears those messages, so a save that runs beside it must not add them again.
      if (unsaved) bState.unsavedChats.delete(expectedCharacter);
      const keepUnsaved = () => {
        if (!unsaved) return;
        bState.unsavedChats.set(expectedCharacter, [...unsaved, ...(bState.unsavedChats.get(expectedCharacter) || [])]);
        if (bState.memory && bState.build?.characterName === expectedCharacter) bState.memory = withUnsavedChat(bState.memory);
      };
      const pendingPrefs = bState.pendingManualPrefs && typeof bState.pendingManualPrefs === 'object'
        ? bState.pendingManualPrefs
        : null;
      const mergedPendingKeys = [];
      let mergedPlaystyle = patch.playstyle;
      let mergedCoreProfile = patch.coreProfile;
      const previousGoalBeforeRetry = bState.pendingGoalBaseline || bState.memory?.coreProfile?.targetContent || bState.playstyle?.farmingGoal;
      if (pendingPrefs && !Object.hasOwn(patch, 'goalUpdate')) {
        const retryEntries = Object.entries(pendingPrefs);
        if (retryEntries.length) {
          const basePlaystyle = (patch.playstyle && typeof patch.playstyle === 'object') ? { ...patch.playstyle } : {};
          for (const [k, v] of retryEntries) {
            if (!Object.hasOwn(basePlaystyle, k)) {
              basePlaystyle[k] = v;
              mergedPendingKeys.push(k);
            }
          }
          if (mergedPendingKeys.length) {
            mergedPlaystyle = basePlaystyle;
            if (mergedPendingKeys.includes('farmingGoal') && !Object.hasOwn(mergedCoreProfile || {}, 'targetContent')) {
              mergedCoreProfile = { ...(mergedCoreProfile && typeof mergedCoreProfile === 'object' ? mergedCoreProfile : {}), targetContent: basePlaystyle.farmingGoal };
            }
          }
        }
      }
      const outgoingPatch = mergedPendingKeys.length
        ? { ...patch, playstyle: mergedPlaystyle, ...(mergedCoreProfile ? { coreProfile: mergedCoreProfile } : {}) }
        : patch;
      try {
        const saved = await api.pobSaveMemory(expectedCharacter, { ...chatToo, ...outgoingPatch });
        // A change of goals that is refused saves nothing at all.
        if (!saved || typeof saved !== 'object' || saved.ok===false || saved.goalChange?.applied === false) keepUnsaved();
        if (!saved || typeof saved !== 'object' || saved.ok===false) return false;
        if (bState.build?.characterName !== expectedCharacter || loadSeq !== savedBuildLoadSeq) return false;
        let retriedGoalApplied = false;
        if (mergedPendingKeys.length && saved.goalChange?.applied !== false && bState.pendingManualPrefs === pendingPrefs) {
          for (const k of mergedPendingKeys) {
            if (Object.is(pendingPrefs[k], mergedPlaystyle[k])) {
              delete pendingPrefs[k];
              if (k === 'farmingGoal') {
                retriedGoalApplied = true;
                bState.pendingGoalBaseline = null;
              }
            }
          }
        }
        const { goalChange, ...savedMemory } = saved;
        adoptSavedMemory(savedMemory, saveSeq);
        if (retriedGoalApplied && previousGoalBeforeRetry !== bState.playstyle?.farmingGoal) {
          bumpCalcRev();
          runLabAfterChange();
        }
        return goalChange ? { ...savedMemory, goalChange } : savedMemory;
      } catch {
        keepUnsaved();
        return false;
      }
    }

    /** The memory of the loaded character with the messages that could not be saved yet. */
    function withUnsavedChat(memory) {
      const messages = bState.unsavedChats?.get(bState.build?.characterName);
      if (!messages) return memory;
      const saved = memory?.chatMessages || [];
      const isSaved = (msg) => saved.some((m) => m.role === msg.role && (msg.questionId ? m.questionId === msg.questionId : m.at === msg.at && m.text === msg.text));
      return { ...memory, chatMessages: [...saved, ...messages.filter((msg) => !isSaved(msg))].sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0)) };
    }

    // Every save returns the whole memory, so only the newest reply may replace what is on screen.
    function adoptSavedMemory(savedMemory, saveSeq) {
      if (saveSeq <= memorySaveAppliedSeq) return;
      memorySaveAppliedSeq = saveSeq;
      bState.memory = withUnsavedChat(savedMemory);
      const character = bState.build?.characterName;
      // Something else was saved, so the chat can be saved now as well.
      if (bState.unsavedChats?.has(character)) persistMemoryPatch({}, character).then(() => renderCoachThread());
      renderHistoryPanel();
      renderFeatureAnswers();
    }

    function coachingMemoryContext() {
      // Send the declared coaching goals and decision ledger, never the full local chat archive.
      return {
        coreProfile: bState.memory?.coreProfile ? { ...bState.memory.coreProfile } : undefined,
        decisions: (bState.memory?.decisions || []).map((decision) => ({ ...decision })),
        habitNotes: (bState.memory?.habitNotes || []).slice(0,100),
        dreamNotes: [...(bState.memory?.dreamNotes || [])],
        playstyle: { ...bState.playstyle, focusTick: getEffectiveFocusTick() },
      };
    }

    const intakeGoalLabels = {
      balanced: 'Balanced', mapping: 'Farming Mobs', bossing: 'Bossing',
      leveling: 'Leveling to Maps', tanky: 'Tanky & Hardcore', 'all-rounder': 'Balanced',
    };
    const intakeButtonLabels = { chill: '1–2 Chill', medium: '3–4 Active', combo: 'Full Combo' };

    function goalMemorySnapshot(memory = bState.memory) {
      return JSON.parse(JSON.stringify({
        coreProfile: memory?.coreProfile || {},
        playstyle: memory?.playstyle || {},
        decisions: memory?.decisions || [],
      }));
    }

    function syncSavedGoalControls() {
      const previousGoal = bState.playstyle.farmingGoal;
      const saved = bState.memory?.playstyle;
      if (!saved) return;
      const pending = bState.pendingManualPrefs || null;
      for (const key of ['farmingGoal', 'buttonComfort', 'deathPattern']) {
        if (pending && Object.hasOwn(pending, key)) continue;
        if (Object.hasOwn(saved, key)) bState.playstyle[key] = saved[key];
      }
      if (previousGoal !== bState.playstyle.farmingGoal) {
        bumpCalcRev();
        runLabAfterChange();
      }
      syncPlaystyleControlsFromState();
    }

    function renderGoalUpdateBanner() {
      if (goalUndo && (goalUndo.character !== bState.build?.characterName || goalUndo.loadSeq !== savedBuildLoadSeq)) goalUndo = null;
      $('build-coach-goal-update-banner')?.classList.toggle('hidden', !goalUndo);
      const undo = $('build-goal-undo-btn');
      if (undo) undo.disabled = goalUndoBusy || dreamSaveInFlight;
      const summary = $('build-coach-goal-update-summary');
      if (!summary) return;
      const labels = {
        targetContent: 'Goal', buttonComfort: 'Buttons', plannedGoal: 'Plan',
        buildStyle: 'Build approach', economyMode: 'Economy', playstyleFeel: 'Playstyle',
        mustKeep: 'Must keep', avoidThings: 'Avoid', extraNotes: 'Notes',
      };
      const choices = {
        targetContent: intakeGoalLabels, buttonComfort: intakeButtonLabels,
        buildStyle: { guided: 'Following a Guide', diy: 'DIY Custom Build', hybrid: 'Hybrid' },
        economyMode: { 'trade-budget': 'Budget Trade', 'trade-high': 'High-Budget Trade', ssf: 'SSF' },
      };
      const changes = goalUndo?.change?.changes || {};
      summary.textContent = Object.entries(changes).filter(([key]) => Object.hasOwn(labels, key))
        .map(([key, value]) => `${labels[key]}: ${choices[key]?.[value] || value || 'Cleared'}`).join(' · ')
        || (goalUndo ? 'Build Coach saved your new goals.' : '');
    }

    async function undoCoachGoalUpdate() {
      const pending = goalUndo;
      if (!pending || goalUndoBusy || dreamSaveInFlight || pending.character !== bState.build?.characterName || pending.loadSeq !== savedBuildLoadSeq) return;
      goalUndoBusy = true;
      renderGoalUpdateBanner();
      try {
        const { previousCoreProfile, previousPlaystyle, previousDecisions, expectedCoreProfile, expectedPlaystyle, expectedDecisions } = pending.change;
        const saved = await persistMemoryPatch({
          undoGoalUpdate: { previousCoreProfile, previousPlaystyle, previousDecisions, expectedCoreProfile, expectedPlaystyle, expectedDecisions },
        }, pending.character);
        if (pending.character !== bState.build?.characterName || pending.loadSeq !== savedBuildLoadSeq) return;
        if (saved?.goalChange?.applied && saved.goalChange.undone) {
          syncSavedGoalControls();
          if (goalUndo === pending) goalUndo = null;
          showToast('Character Goals Restored', 'Your previous goals and build decisions were restored. Chat history was preserved.');
        } else if (saved?.goalChange?.reason === 'stale') {
          syncSavedGoalControls();
          if (goalUndo === pending) goalUndo = null;
          showToast('Goals Have Changed', 'Newer goal or build memory changes were preserved. Nothing was undone.');
        } else {
          showToast('Could Not Undo Goals', 'Your saved goals were not changed. Please try again.');
        }
      } finally {
        goalUndoBusy = false;
        renderCoachIntake();
      }
    }

    function normalizeSharedGoal(goal) {
      return ['balanced', 'mapping', 'bossing'].includes(goal) ? goal : 'balanced';
    }

    function normalizeSharedButtons(buttons) {
      return ['chill', 'medium', 'combo'].includes(buttons) ? buttons : 'medium';
    }

    function savedIntakeGoal(profile = bState.memory?.coreProfile) {
      const currentGoal = normalizeSharedGoal(bState.playstyle?.farmingGoal);
      if (currentGoal === 'balanced' && ['leveling', 'tanky'].includes(profile?.targetContent)) return profile.targetContent;
      return currentGoal;
    }

    function setIntakeGoalSelection(value) {
      const field = $('build-intake-goal');
      if (!field) return;
      field.querySelector('[data-legacy-goal]')?.remove();
      if (['leveling', 'tanky'].includes(value)) {
        const legacy = document.createElement('option');
        legacy.dataset.legacyGoal = 'true';
        legacy.value = value;
        legacy.disabled = true;
        legacy.hidden = true;
        legacy.textContent = `Saved: ${intakeGoalLabels[value]} (choose a new goal to change)`;
        field.appendChild(legacy);
      }
      field.value = value;
    }

    function populateCoachIntake(profile = {}) {
      const defaults = {
        'build-intake-buttons': normalizeSharedButtons(bState.playstyle?.buttonComfort),
        'build-intake-planned': profile.plannedGoal || '',
        'build-intake-style': profile.buildStyle || 'guided',
        'build-intake-economy': profile.economyMode || 'trade-budget',
        'build-intake-feel': profile.playstyleFeel || '',
        'build-intake-must-keep': profile.mustKeep || '',
      };
      setIntakeGoalSelection(savedIntakeGoal(profile));
      for (const [id, value] of Object.entries(defaults)) {
        const field = $(id);
        if (field) field.value = value;
      }
    }

    function renderCoachIntake() {
      const character = bState.build?.characterName || null;
      const memoryReady = Boolean(character && bState.memory);
      const profile = bState.memory?.coreProfile || {};
      if (intakeFormCharacter !== character) {
        intakeFormCharacter = memoryReady ? character : null;
        intakeEditing = false;
        intakeEditExpected = memoryReady ? goalMemorySnapshot() : null;
        populateCoachIntake(profile);
      }
      const finished = Boolean(profile.intakeCompleted || profile.intakeSkipped);
      const showForm = memoryReady && (!finished || intakeEditing);
      const reEditing = intakeEditing && finished;
      $('build-coach-intake-card')?.classList.toggle('hidden', !showForm);
      $('build-coach-intake-summary')?.classList.toggle('hidden', !memoryReady || showForm);
      if ($('build-intake-save-btn')) $('build-intake-save-btn').textContent = reEditing ? 'Update Character Goals ($0)' : 'Save Character Goals ($0)';
      if ($('build-intake-skip-btn')) $('build-intake-skip-btn').textContent = reEditing ? 'Cancel' : 'Skip — Start Chatting Now';
      const summary = $('build-intake-summary-text');
      if (summary) {
        const goal = intakeGoalLabels[savedIntakeGoal(profile)];
        const buttons = intakeButtonLabels[bState.playstyle?.buttonComfort || 'medium'];
        const economy = { 'trade-budget': 'Budget Trade', 'trade-high': 'High-Budget Trade', ssf: 'SSF' }[profile.economyMode];
        summary.textContent = profile.intakeCompleted
          ? ['Character goals saved', goal, buttons, economy, profile.plannedGoal, profile.playstyleFeel, profile.mustKeep && `Keep: ${profile.mustKeep}`].filter(Boolean).join(' · ')
          : 'Intake skipped';
        summary.title = summary.textContent;
      }
      const saving = intakeSavingCharacter === character && Boolean(character);
      for (const id of ['build-intake-save-btn', 'build-intake-skip-btn', 'build-intake-edit-btn', 'build-coach-goals-btn', 'build-goal-edit-btn']) {
        if ($(id)) $(id).disabled = saving || !memoryReady;
      }
      renderGoalUpdateBanner();
      if (typeof renderStaleCoachGoal === 'function') renderStaleCoachGoal();
    }

    function openCoachIntakeEdit() {
      if (!bState.build?.characterName || !bState.memory || intakeSavingCharacter === bState.build.characterName) return;
      const profile = bState.memory.coreProfile;
      if (!intakeEditing && (profile?.intakeCompleted || profile?.intakeSkipped)) {
        populateCoachIntake(profile);
        intakeEditing = true;
        intakeEditExpected = goalMemorySnapshot();
      }
      renderCoachIntake();
      $('build-intake-goal')?.focus();
    }

    async function saveCoachIntake({ skip = false } = {}) {
      const character = bState.build?.characterName;
      if (!character || !bState.memory || intakeSavingCharacter === character) return;
      const existing = bState.memory.coreProfile || {};
      if (skip && (existing.intakeCompleted || (intakeEditing && existing.intakeSkipped))) {
        intakeEditing = false;
        intakeEditExpected = null;
        renderCoachIntake();
        return;
      }
      const value = (id, fallback = '') => $(id)?.value?.trim() || fallback;
      const chosenGoal = value('build-intake-goal', savedIntakeGoal(existing));
      const coreProfilePatch = {
        ...(['leveling', 'tanky'].includes(chosenGoal) ? {} : { targetContent: normalizeSharedGoal(chosenGoal) }),
        buttonComfort: normalizeSharedButtons(value('build-intake-buttons', bState.playstyle?.buttonComfort || 'medium')),
        plannedGoal: value('build-intake-planned'),
        buildStyle: value('build-intake-style', 'guided'),
        economyMode: value('build-intake-economy', 'trade-budget'),
        mustKeep: value('build-intake-must-keep'),
      };
      const patch = skip
        ? { coreProfile: { intakeCompleted: false, intakeSkipped: true, updatedAt: new Date().toISOString() } }
        : {
          goalUpdate: { coreProfilePatch, expected: intakeEditExpected || goalMemorySnapshot(), source: 'intake' },
          coreProfile: { playstyleFeel: value('build-intake-feel') },
        };
      const loadSeq = savedBuildLoadSeq;
      intakeSavingCharacter = character;
      renderCoachIntake();
      try {
        const saved = await persistMemoryPatch(patch, character);
        if (bState.build?.characterName !== character || loadSeq !== savedBuildLoadSeq) return;
        if (saved && (skip || saved.goalChange?.applied || saved.goalChange?.reason === 'unchanged')) {
          if (!skip) {
            syncSavedGoalControls();
            if (saved.goalChange?.applied) goalUndo = null;
          }
          intakeEditing = false;
          intakeEditExpected = null;
        } else if (saved?.goalChange?.reason === 'stale') {
          showToast('Goals Changed While Editing', 'Your newer saved goals were preserved. Cancel and reopen Edit Goals before applying your changes.');
          if (!intakeEditing && !bState.memory?.coreProfile?.intakeCompleted) {
            // First-time intake can be reopened against the latest saved memory.
            intakeEditExpected = goalMemorySnapshot();
          }
        }
        else showToast('Character Goals', 'Could not save your goals. Please try again.');
      } finally {
        if (intakeSavingCharacter === character) intakeSavingCharacter = null;
        renderCoachIntake();
      }
    }

    async function saveGuidanceGoalPatch(coreProfilePatch) {
      const character = bState.build?.characterName;
      if (!character || !bState.memory) return false;
      const loadSeq = savedBuildLoadSeq;
      const expected = goalMemorySnapshot();
      const previousDraftMatches = intakeEditing && JSON.stringify(intakeEditExpected) === JSON.stringify(expected);
      // Explicit dropdown changes update the shared profile and retire older completed goal decisions.
      // Before intake is completed, keep the existing unanswered/skipped intake status.
      const completed = bState.memory.coreProfile?.intakeCompleted;
      const previousGoal = bState.playstyle.farmingGoal;
      const playstyle = {};
      if (Object.hasOwn(coreProfilePatch, 'targetContent')) playstyle.farmingGoal = coreProfilePatch.targetContent;
      if (Object.hasOwn(coreProfilePatch, 'buttonComfort')) playstyle.buttonComfort = coreProfilePatch.buttonComfort;
      const pending = (bState.pendingManualPrefs ||= {});
      for (const [k, v] of Object.entries(playstyle)) {
        pending[k] = v;
        bState.playstyle[k] = v;
      }
      const patch = completed
        ? { goalUpdate: { coreProfilePatch, expected, source: 'intake' } }
        : { playstyle, ...(Object.hasOwn(coreProfilePatch, 'targetContent') ? { coreProfile: { targetContent: coreProfilePatch.targetContent } } : {}) };
      const saved = await persistMemoryPatch(patch, character);
      if (bState.build?.characterName !== character || loadSeq !== savedBuildLoadSeq) return false;
      if (!saved) {
        if (Object.hasOwn(playstyle, 'farmingGoal')) bState.pendingGoalBaseline = previousGoal;
        renderCoachIntake();
        showToast('Character Goals', 'Could not save that preference right now. Your selection is kept until it saves.');
        return false;
      }
      if (completed && !saved.goalChange?.applied && saved.goalChange?.reason !== 'unchanged') {
        for (const k of Object.keys(playstyle)) delete pending[k];
        syncSavedGoalControls();
        if (previousGoal !== bState.playstyle.farmingGoal) {
          bumpCalcRev();
          runLabAfterChange();
        }
        renderCoachIntake();
        showToast('Character Goals', 'Could not apply that preference. Your saved goals were kept.');
        return false;
      }
      for (const k of Object.keys(playstyle)) delete pending[k];
      syncSavedGoalControls();
      if (previousGoal !== bState.playstyle.farmingGoal) {
        bumpCalcRev();
        runLabAfterChange();
      }
      if (!completed || saved.goalChange?.applied) goalUndo = null;
      if (intakeEditing && previousDraftMatches) {
        // A deliberate change in Build Guidance is reflected in an already-open goal editor.
        // Other unsaved form fields are retained without rebasing an already-stale draft.
        if (Object.hasOwn(coreProfilePatch, 'targetContent')) setIntakeGoalSelection(savedIntakeGoal());
        if (Object.hasOwn(coreProfilePatch, 'buttonComfort') && $('build-intake-buttons')) $('build-intake-buttons').value = normalizeSharedButtons(bState.playstyle.buttonComfort);
        intakeEditExpected = goalMemorySnapshot();
      } else if (!intakeEditing && !completed) {
        intakeEditExpected = goalMemorySnapshot();
      }
      renderCoachIntake();
      return true;
    }

    async function addRecommendationHistory(entry) {
      if (!entry || !entry.summary) return;
      const list = Array.isArray(bState.memory?.recommendationHistory) ? [...bState.memory.recommendationHistory] : [];
      list.unshift({
        id: `rec_${Date.now().toString(36)}`,
        at: new Date().toISOString(),
        kind: entry.kind || 'Coach',
        summary: String(entry.summary).slice(0, 240),
        detail: String(entry.detail || '').slice(0, 420),
      });
      await persistMemoryPatch({ recommendationHistory: list.slice(0, 40) });
    }

    async function refreshStatus() {
      const reqSeq = ++statusReqSeq;
      if (api.pobGetStatus) {
        try {
          const st = await api.pobGetStatus(getActiveCharHint());
          if (reqSeq !== statusReqSeq) return;
          bState.status = st;
          const btn = $('build-smart-pob-btn');
          if (btn && bState.status) btn.textContent = bState.status.buttonLabel;
          const badge = $('build-pob-status-pill');
          if (badge && bState.status) {
            badge.textContent = !bState.status.installed
              ? 'PoB2 Not Installed'
              : bState.status.hasCurrentChar
                ? (bState.status.authenticated ? 'PoB2 Connected · Profile Saved' : 'PoB2 Ready · Profile Saved')
                : !bState.status.authenticated
                  ? 'PoB2 Installed · Sign-In Needed'
                  : 'PoB2 Connected · Ready to Import';
          }
          const pobDetected = Boolean(bState.status?.installed);
          $('build-pob-locate-top-wrap')?.classList.toggle('hidden', pobDetected);
          $('build-pob-locate-btn')?.classList.toggle('hidden', pobDetected);
        } catch {
          // ignore
        }
      }
      if (api.pobEngineStatus) {
        try {
          const eng = await api.pobEngineStatus();
          if (reqSeq !== statusReqSeq) return;
          bState.engineStatus = eng;
          const detected = Boolean(bState.status?.installed || bState.engineStatus?.available);
          $('build-pob-locate-top-wrap')?.classList.toggle('hidden', detected);
          $('build-pob-locate-btn')?.classList.toggle('hidden', detected);
          renderLabEnginePill();
        } catch {
          // ignore
        }
      }
    }

    function renderLabEnginePill() {
      const pill = $('build-lab-engine-pill');
      const meta = $('build-lab-meta');
      const cancelBtn = $('build-lab-cancel-btn');
      const refreshBtn = $('build-lab-refresh-btn');
      if (cancelBtn) cancelBtn.classList.toggle('hidden', !bState.loadingLab);
      if (refreshBtn) refreshBtn.disabled = bState.loadingLab;

      if (meta) {
        const lastIso = bState.labLastRefreshedAt || bState.memory?.lastLabAt || null;
        const lastTxt = lastIso ? `Last refreshed: ${formatShortTimeAgo(lastIso)}` : 'Not calculated yet';
        const etaTxt = `Est. refresh time: ${formatEtaSeconds()}`;
        const outdatedTxt = bState.pobLab && !isCurrent(bState.pobLab) && !bState.loadingLab ? ' · Outdated: click Refresh' : '';
        const deferredTxt = bState.labDeferredUntilTown ? ' · Paused until Town/Hideout (or click Refresh)' : '';
        const slimTxt = slimModeEnabled() ? ' · Slim Mode: manual refresh only' : '';
        meta.textContent = `${lastTxt} · ${etaTxt}${outdatedTxt}${deferredTxt}${slimTxt}`;
      }

      if (!pill) return;
      if (bState.loadingLab) {
        pill.textContent = `⚙️ Calculating Path of Building 2 recommendations (${formatEtaSeconds()})...`;
        return;
      }
      if (!bState.engineStatus?.available) {
        pill.textContent = 'Install Path of Building 2 (or click Locate PoB2 Folder) to unlock instant $0 local simulations';
        return;
      }
      if (!bState.build?.rawXml) {
        pill.textContent = 'Click "Update Character Sheet" once to unlock live local PoB2 Lab math!';
        return;
      }
      const ver = bState.engineStatus.pobVersion ? ` v${bState.engineStatus.pobVersion}` : '';
      pill.textContent = `✓ Live Local PoB2 Engine${ver} Ready ($0 AI · Read-Only)`;
    }

    function detectCampaignContext(ps = bState.playstyle) {
      const live = bState.build ? getLiveCharForBuild() : state.autoCharacter;
      // The current zone says nothing about another character's build, nor about the last seen character
      // when it was entered before the log confirmed who is playing.
      const zoneApplies = !state.autoCharacter?.name || (Boolean(live) && !state.currentZoneUnconfirmed);
      const zoneName = zoneApplies ? String(state.currentZone || state.currentZoneGuide?.name || '').trim() : '';
      const lvl = Number(live?.level || bState.build?.level || 0);
      const tier = String(ps?.waystoneTier || 'auto').toLowerCase();
      // Refuge is progression evidence; a level-65 hideout alone is only an Auto hint.
      if (/ziggurat refuge/i.test(zoneName) || (tier === 'auto' && lvl >= 65 && /\bhideout\b/i.test(zoneName))) {
        return { inCampaign: false, actNum: 7, actLabel: '' };
      }
      const actRaw = zoneApplies ? state.currentZoneGuide?.act : undefined;
      // The resistance penalty of an act stays, so going back to an earlier act changes nothing.
      const owner = (live?.name || bState.build?.characterName || '').trim().toLowerCase();
      const actNum = resistanceAct(live || bState.build, state.clientConfig?.characterProgress?.[owner], actRaw);
      if (actNum === 7) return { inCampaign: false, actNum: 7, actLabel: '' };
      if (!actNum && /\bhideout\b/i.test(zoneName)) return { inCampaign: false, actNum, actLabel: '' };
      if (/\b(?:atlas|waystone|reliquary vault|citadel|crux of nothingness)\b/i.test(zoneName)) {
        return { inCampaign: false, actNum: 0, actLabel: '' };
      }
      if (actNum) return { inCampaign: true, actNum, actLabel: `Act ${actNum}` };
      if (lvl > 0 && lvl <= 65) {
        return { inCampaign: true, actNum: 0, actLabel: '' };
      }
      return { inCampaign: false, actNum: 0, actLabel: '' };
    }

    function getEffectiveWaystoneTier(ps = bState.playstyle) {
      const raw = String(ps?.waystoneTier || 'auto').toLowerCase();
      if (raw !== 'auto') return raw;
      return detectCampaignContext(ps).inCampaign ? 'campaign' : 'auto';
    }

    function getScenarioKey() {
      const tier = getEffectiveWaystoneTier();
      const { actNum } = detectCampaignContext();
      if (tier !== 'campaign') return tier === 'auto' && actNum === 7 ? 'auto|7' : tier;
      return `campaign|${actNum || 'by level'}`;
    }

    // The three functions below derive the same values from the character level as pob_worker.lua does.
    const FIXED_ENEMY_LEVELS = { 't1-5': 68, 't6-10': 73, 't11-15': 78, 't16+': 82, pinnacle: 82 };
    const ACT_START_LEVELS = [17, 32, 45, 55, 61, 66];

    /** The campaign act PoB2 calculates for (0 = endgame), its resistance penalty, and the resistance to aim for. */
    function getResistanceContext(level, ps = bState.playstyle) {
      const tier = getEffectiveWaystoneTier(ps);
      const { actNum } = detectCampaignContext(ps);
      const actByLevel = ACT_START_LEVELS.filter((start) => level >= start).length + 1;
      const act = FIXED_ENEMY_LEVELS[tier] || actNum === 7 ? 7 : tier === 'campaign' && actNum ? actNum : actByLevel;
      return { act: act <= 6 ? act : 0, penalty: act > 1 ? -10 * (act - 1) : 0, target: [25, 40, 55][act - 1] || 75 };
    }

    function currentBuildPayload(build, playstyle) {
      const level = getPobCharLevel();
      const { act } = getResistanceContext(level, playstyle);
      return { ...buildPayloadForAi(build, playstyle), level, campaignAct: act || 7,
        ...(act === 0 ? { endgameResPenalty: true } : {}) };
    }

    function getPobLevelInputs(level, ps) {
      const tier = getEffectiveWaystoneTier(ps);
      const enemyLevel = FIXED_ENEMY_LEVELS[tier] || Math.min(level, tier === 'campaign' ? 65 : 82);
      // A chosen area decides the level of its boss as well. PoB2 knows no enemy above level 85.
      const bossLevel = tier === 'auto' ? Math.min(85, level) : enemyLevel;
      return [enemyLevel, bossLevel, getResistanceContext(level, ps).penalty].join('|');
    }

    function doesLevelChangeAffectPob(prevLevel, nextLevel, ps = bState.playstyle) {
      const prev = Number(prevLevel || 0);
      const next = Number(nextLevel || 0);
      if (!(prev > 0) || !(next > 0) || prev === next) return false;
      if (getPobLevelInputs(prev, ps) !== getPobLevelInputs(next, ps)) return true;
      // Support gem tier unlock levels (T2=22, T3=41, T4/5=52) matter only when Max Gem Tier is Auto (0)
      return !Number(ps?.maxSupportTier || 0) && [22, 41, 52].some((start) => (prev < start) !== (next < start));
    }

    function syncPlaystyleControlsFromState() {
      const ps = bState.playstyle;
      const wsSel = $('build-waystone-select');
      if (wsSel) {
        const camp = detectCampaignContext();
        const autoOpt = wsSel.querySelector('option[value="auto"]');
        if (autoOpt) {
          autoOpt.textContent = camp.inCampaign
            ? `Campaign${camp.actLabel ? ` (${camp.actLabel} · Auto)` : ' (Auto)'}`
            : 'Auto (Endgame · By Level)';
        }
        wsSel.value = ps.waystoneTier || 'auto';
      }
      if ($('build-goal-select')) $('build-goal-select').value = ps.farmingGoal || 'balanced';
      if ($('build-buttons-select')) $('build-buttons-select').value = ps.buttonComfort || 'medium';
      if (!intakeEditing) setIntakeGoalSelection(savedIntakeGoal());
      if ($('build-intake-buttons') && !intakeEditing) $('build-intake-buttons').value = normalizeSharedButtons(ps.buttonComfort);
      if ($('build-trade-mode-select')) $('build-trade-mode-select').value = ps.tradeMode || 'both';
      const isAuto = ps.sliderMode !== 'manual';
      if ($('build-slider-auto-chk')) $('build-slider-auto-chk').checked = isAuto;
      if ($('build-focus-slider')) {
        $('build-focus-slider').value = String(getEffectiveFocusTick(ps));
        $('build-focus-slider').disabled = isAuto;
      }
      if ($('build-focus-label')) {
        $('build-focus-label').textContent = isAuto ? 'Auto' : (FOCUS_LABELS[ps.focusTick] || FOCUS_LABELS[4]);
      }
    }

    function syncTargetUi() {
      const inp = $('build-target-input');
      const pill = $('build-target-linked-pill');
      if (inp && !inp.value && bState.targetBuildInput) {
        inp.value = bState.targetBuildInput;
      }
      if (pill) {
        if (bState.targetBuildLabel) {
          pill.textContent = `✓ Following: ${bState.targetBuildLabel}`;
          pill.classList.remove('hidden');
        } else {
          pill.classList.add('hidden');
        }
      }
    }

    const EMOTION_PRICES_TTL_MS = 15 * 60 * 1000;
    let priceRequest = 0;
    let pricePending = null;
    function fetchEmotionPricesIfNeeded() {
      const league = getCurrentLeague();
      if (pricePending?.league === league) return pricePending.promise;
      const request = ++priceRequest;
      const promise = loadEmotionPrices(request).finally(() => {
        if (request === priceRequest) pricePending = null;
      });
      pricePending = { league, promise };
      return promise;
    }

    async function loadEmotionPrices(request) {
      const league = getCurrentLeague();
      if (
        bState.emotionPrices &&
        bState.emotionPrices.league === league &&
        bState.emotionPrices.exaltedConversionVerified !== false &&
        Number(bState.emotionPrices.fetchedAt || 0) > 0 &&
        (Date.now() - Number(bState.emotionPrices.fetchedAt)) < EMOTION_PRICES_TTL_MS
      ) {
        return bState.emotionPrices;
      }
      try {
        const res = await hubFetch(`/api/build/emotion-prices?league=${encodeURIComponent(league)}`);
        if (request !== priceRequest || getCurrentLeague() !== league) return null;
        if (res?.ok && res.exaltedConversionVerified === true && !res.error) {
          bState.emotionPrices = {
            ...res,
            league,
            exaltedConversionVerified: true,
            fetchedAt: Date.now(),
          };
          return bState.emotionPrices;
        }
      } catch {
        // fallback gracefully
      }
      return null;
    }

    function priceAnointments(list = []) {
      const league = getCurrentLeague();
      const cacheValid = Boolean(
        bState.emotionPrices &&
        bState.emotionPrices.league === league &&
        bState.emotionPrices.exaltedConversionVerified !== false &&
        Number(bState.emotionPrices.fetchedAt || 0) > 0 &&
        (Date.now() - Number(bState.emotionPrices.fetchedAt)) < EMOTION_PRICES_TTL_MS
      );
      const ep = cacheValid ? (bState.emotionPrices?.emotions || {}) : {};
      const divRate = cacheValid ? bState.emotionPrices.divineExaltedRate : null;
      return (list || []).map((a) => {
        const emotions = Array.isArray(a.emotions) ? a.emotions : [];
        let totalEx = 0;
        let pricedAll = emotions.length > 0;
        const emotionDetails = emotions.map((shortName) => {
          const hit = ep[String(shortName || '').toLowerCase()];
          if (hit && hit.exaltedValue > 0) {
            totalEx += hit.exaltedValue;
            return { shortName, fullName: hit.fullName, ex: hit.exaltedValue };
          }
          pricedAll = false;
          return { shortName, fullName: `Liquid ${shortName}`, ex: null };
        });
        return {
          ...a,
          emotionDetails,
          pricedLeague: cacheValid ? league : null,
          pricedAt: cacheValid ? Number(bState.emotionPrices?.fetchedAt || Date.now()) : null,
          totalEx: pricedAll ? Number(totalEx.toPrecision(6)) : null,
          costLabel: pricedAll ? formatExCost(totalEx, divRate) : (emotions.length ? emotions.join(' + ') : 'See PoB2'),
        };
      });
    }

    /** The Lab does not wait for poe.ninja. Prices that arrive later are added to the anoints on screen. */
    function priceLabAnointsLater() {
      fetchEmotionPricesIfNeeded().then((prices) => {
        const anoints = bState.pobLab?.anointments;
        if (!prices || prices !== bState.emotionPrices || !anoints?.length || anoints.every((a) => a.pricedAt === prices.fetchedAt)) return;
        bState.pobLab = { ...bState.pobLab, anointments: priceAnointments(anoints) };
        renderLabView();
      });
    }

    /** The build check with the present Lab numbers and main skills. */
    async function refreshAnalysis() {
      if (!api.pobAnalyzeBuild || !bState.build) return;
      const { build } = bState;
      const askedRev = calcRev;
      const level = getPobCharLevel();
      const res = await api.pobAnalyzeBuild({
        build: { ...build, level, campaignAct: getResistanceContext(level).act || 7 },
        pobLab: getCurrentLab(),
        focusTick: getEffectiveFocusTick(),
        budget: getEffectiveBudget(),
        league: getCurrentLeague(),
        primarySkills: bState.playstyle.primarySkills || [],
        selectedSkillGroups: getResolvedSelectedSkillGroups(),
      }).catch(() => null);
      if (!res?.analysis || bState.build !== build || calcRev !== askedRev) return;
      bState.analysis = res.analysis;
      renderInstantAnalysisAndPlan();
    }

    /** What happens to the Lab after an import: `running`, or the click it waits for. */
    function getLabStartHint(running) {
      if (slimModeEnabled()) return 'Slim Mode: click Refresh in PoB2 Lab to calculate.';
      return state.clientConfig?.pobLabAutoMode === 'manual' ? 'Click Refresh Lab to calculate.' : running;
    }

    /** After a change by the player. With "Manual only" just the Refresh button calculates. */
    function runLabAfterChange() {
      if (!hasSelectedMainSkills()) return;
      if (state.clientConfig?.pobLabAutoMode === 'manual') renderLabEnginePill();
      else runLocalPobLab();
    }

    async function runLocalPobLab({ forceRefreshAnoints = false, isAuto = false, explicitRefresh = false } = {}) {
      if (slimModeEnabled() && !explicitRefresh) {
        bState.labDeferredUntilTown = false;
        renderLabEnginePill();
        return;
      }
      if (!bState.build || !api.pobEngineLabReport || !bState.engineStatus?.available) {
        renderLabEnginePill();
        renderLabView();
        return;
      }
      if (!bState.build.rawXml) {
        renderLabEnginePill();
        renderLabView();
        return;
      }

      if (isAuto) {
        const mode = state.clientConfig?.pobLabAutoMode || 'town';
        if (mode === 'manual') {
          bState.labDeferredUntilTown = false;
          renderLabEnginePill();
          return;
        }
        if (mode === 'town' && isInCombatZone()) {
          bState.labDeferredUntilTown = true;
          renderLabEnginePill();
          return;
        }
      }

      if (bState.loadingLab) {
        bState.pendingLabRescan = true;
        pendingLabExplicitRefresh ||= explicitRefresh;
        pendingLabAnointRefresh ||= forceRefreshAnoints;
        return;
      }
      const selectedGroups = getResolvedSelectedSkillGroups();
      if (!selectedGroups.length && !isAuto) {
        requireMainSkillSelected('calculate PoB2 Lab recommendations');
        return;
      }
      bState.pendingLabRescan = false;
      pendingLabExplicitRefresh = false;
      pendingLabAnointRefresh = false;
      const runChar = bState.build.characterName;
      const runImportedAt = bState.build.importedAt;
      const runCalcRev = calcRev;
      const runCharLevel = getBuildCharLevel();
      const runXml = bState.build.rawXml;
      const startedAt = Date.now();
      bState.labDeferredUntilTown = false;
      bState.loadingLab = true;
      activeLabExplicitRefresh = explicitRefresh;
      renderLabEnginePill();
      renderLabView();
      let lostBecause = 'Your build, level or settings changed while PoB2 was calculating.';

      try {
        const campCtx = detectCampaignContext();
        const liveCharLevel = getLiveCharLevel();
        // Even before a user checks their Main Damage Skill(s), run a quick LOAD_XML so Character Snapshot
        // shows accurate Act-adjusted Resistances, EHP, and Passive Tree Outline!
        if (!selectedGroups.length) {
          const loadOnly = await api.pobEngineLoad({
            characterName: runChar,
            rawXml: runXml,
            waystoneTier: getEffectiveWaystoneTier(),
            campaignAct: campCtx.actNum || undefined,
            liveCharLevel,
            farmingGoal: bState.playstyle.farmingGoal,
          });
          if (bState.build?.characterName !== runChar || bState.build?.importedAt !== runImportedAt || calcRev !== runCalcRev) return;
          if (loadOnly?.ok) {
            bState.scenarios = { ...loadOnly, calcRev: runCalcRev };
            if (loadOnly.passiveTreeOutline) {
              await persistMemoryPatch({ passiveTreeOutline: loadOnly.passiveTreeOutline });
            }
          }
          lostBecause = '';
          return;
        }

        const cachedAnointsLevel = Number(bState.memory?.cachedAnointmentsLevel || 0);
        const currentLeagueForAnoints = getCurrentLeague();
        const cachedAnointsLeague = String(bState.memory?.cachedAnointmentsLeague || '').trim();
        const cachedAnointsMs = Date.parse(bState.memory?.cachedAnointmentsAt || '');
        const cachedAnointsExpired = !Number.isFinite(cachedAnointsMs) || (Date.now() - cachedAnointsMs) >= EMOTION_PRICES_TTL_MS;
        const cachedAnointsWrongLeague = Boolean(cachedAnointsLeague && cachedAnointsLeague !== currentLeagueForAnoints);
        // Legacy anointment caches lacking a saved calculation level must NOT remain eligible across level changes!
        const cachedAnointsStaleForLevel = Boolean(
          runCharLevel > 0 && (
            !(cachedAnointsLevel > 0) ||
            doesLevelChangeAffectPob(cachedAnointsLevel, runCharLevel, bState.playstyle)
          )
        );
        const campAct = campCtx.actNum || undefined;
        const effWaystone = getEffectiveWaystoneTier();
        const focusTick = getEffectiveFocusTick();
        // Everything besides the level that decides which anoints come out best.
        const anointsKey = JSON.stringify([runImportedAt, selectedGroups, focusTick, bState.playstyle.farmingGoal, effWaystone, campAct ?? null]);
        const hasCachedAnoints = !forceRefreshAnoints && !cachedAnointsStaleForLevel && bState.memory?.cachedAnointmentsKey === anointsKey && Array.isArray(bState.memory?.cachedAnointments) && bState.memory.cachedAnointments.length > 0;
        const primaryGroupIdx = selectedGroups[0] || bState.build?.mainSocketGroup || undefined;
        const [loadRes, labRes] = await Promise.all([
          api.pobEngineLoad({
            characterName: runChar,
            rawXml: runXml,
            waystoneTier: effWaystone,
            campaignAct: campAct,
            liveCharLevel,
            farmingGoal: bState.playstyle.farmingGoal,
            selectedSkillGroups: selectedGroups,
          }),
          api.pobEngineLabReport({
            characterName: runChar,
            rawXml: runXml,
            focusTick,
            waystoneTier: effWaystone,
            campaignAct: campAct,
            liveCharLevel,
            farmingGoal: bState.playstyle.farmingGoal,
            includeAnoints: !hasCachedAnoints,
            socketGroupIndex: primaryGroupIdx,
            selectedSkillGroups: selectedGroups,
          }),
        ]);

        const postAwaitLevel = getBuildCharLevel();
        const levelChangedMidRun = Boolean(
          runCharLevel > 0 &&
          postAwaitLevel > 0 &&
          doesLevelChangeAffectPob(runCharLevel, postAwaitLevel, bState.playstyle)
        );
        // Guard against character switches, fresh imports, mid-run skill/playstyle changes, OR mid-run level threshold changes!
        if (bState.build?.characterName !== runChar || bState.build?.importedAt !== runImportedAt || calcRev !== runCalcRev || levelChangedMidRun) return;
        if (labRes?.cancelled || loadRes?.cancelled) {
          lostBecause = '';
          showToast('Build Lab Cancelled', 'Click Refresh Calculated Recommendations whenever you want to run it.');
          return;
        }

        if (loadRes?.ok) {
          bState.scenarios = { ...loadRes, ...labRes?.scenarios, calcRev: runCalcRev };
        } else if (labRes?.scenarios) {
          bState.scenarios = { ...labRes.scenarios, calcRev: runCalcRev };
        }
        if (labRes?.ok) {
          bState.labDeferredUntilTown = false;
          const elapsedMs = Math.max(1500, Math.min(60000, Date.now() - startedAt));
          const rawAnoints = hasCachedAnoints ? bState.memory.cachedAnointments : (labRes.anointments || []);
          const pricedAnoints = priceAnointments(rawAnoints);
          const finishedIso = new Date().toISOString();
          bState.labLastRefreshedAt = finishedIso;
          bState.pobLab = {
            ...labRes,
            scenarios: bState.scenarios,
            anointments: pricedAnoints,
            calcRev: runCalcRev,
          };
          lostBecause = '';
          priceLabAnointsLater();
          await refreshAnalysis();
          if (api.saveClientConfig) {
            state.clientConfig = await api.saveClientConfig({ pobLastRunMs: elapsedMs }).catch(() => state.clientConfig);
          }
          if (bState.build?.characterName !== runChar || bState.build?.importedAt !== runImportedAt || calcRev !== runCalcRev) {
            return;
          }
          const memPatch = { lastLabAt: finishedIso };
          if (labRes.passiveTreeOutline || loadRes?.passiveTreeOutline) {
            memPatch.passiveTreeOutline = labRes.passiveTreeOutline || loadRes.passiveTreeOutline;
          }
          const currentCharLevel = getBuildCharLevel();
          const leveledAcrossThresholdMidRun = Boolean(
            runCharLevel > 0 &&
            currentCharLevel > 0 &&
            doesLevelChangeAffectPob(runCharLevel, currentCharLevel, bState.playstyle)
          );
          if (!hasCachedAnoints && pricedAnoints.length && !leveledAcrossThresholdMidRun) {
            memPatch.cachedAnointments = pricedAnoints;
            memPatch.cachedAnointmentsAt = finishedIso;
            memPatch.cachedAnointmentsLeague = getCurrentLeague();
            memPatch.cachedAnointmentsLevel = runCharLevel || currentCharLevel || null;
            memPatch.cachedAnointmentsKey = anointsKey;
          } else if (hasCachedAnoints && (cachedAnointsWrongLeague || cachedAnointsExpired) && pricedAnoints.length && !leveledAcrossThresholdMidRun) {
            memPatch.cachedAnointments = pricedAnoints;
            memPatch.cachedAnointmentsAt = finishedIso;
            memPatch.cachedAnointmentsLeague = getCurrentLeague();
          }
          if (leveledAcrossThresholdMidRun) {
            bState.pendingLabRescan = true;
          }
          await persistMemoryPatch(memPatch, runChar);
        } else {
          lostBecause = `PoB2 could not finish: ${labRes?.error || 'no result came back'}.`;
        }
      } catch (err) {
        if (lostBecause) lostBecause = `PoB2 could not finish: ${err.message}.`;
      } finally {
        if (lostBecause && !isAuto && !bState.pendingLabRescan && bState.build?.characterName === runChar) {
          showToast('No New PoB2 Lab Numbers', `${lostBecause} Click Refresh Lab to run it again.`);
        }
        bState.loadingLab = false;
        activeLabExplicitRefresh = false;
        logBuildAction('lab:done', { hasLab: Boolean(bState.pobLab), mainSkill: bState.pobLab?.supportGems?.mainSkill || null });
        renderLabEnginePill();
        renderCharacterSummary();
        renderLabView();
        renderCoachFreshnessBanner();
        updateMainSkillGate();
        if (bState.pendingLabRescan) {
          bState.pendingLabRescan = false;
          const wasExplicit = pendingLabExplicitRefresh;
          const forceAnoints = pendingLabAnointRefresh;
          pendingLabExplicitRefresh = false;
          pendingLabAnointRefresh = false;
          if ((!slimModeEnabled() || wasExplicit) && bState.build && bState.build.rawXml && bState.engineStatus?.available && getResolvedSelectedSkillGroups().length > 0) {
            runLocalPobLab({ forceRefreshAnoints: forceAnoints, isAuto: false, explicitRefresh: wasExplicit });
          } else {
            resolveLabFinishWaiters({ status: 'cancelled' });
          }
        } else {
          resolveLabFinishWaiters({ status: 'completed' });
        }
      }
    }

    function clearShopperPlan() {
      bState.aiPlan = null;
      bState.bundleSimB = null;
      bState.shopperPlanStale = false;
      bState.planOutdatedCharNotice = '';
      bState.planSkillMismatchNotice = '';
      bState.planTargetInput = '';
      bState.targetChangedNotice = false;
      bState.planQueueWarning = '';
    }

    function clearCoachDraftExtras() {
      bState.attachments = [];
      const webOnce = $('build-coach-web-once');
      if (webOnce) webOnce.checked = false;
    }

    function clearCurrentBuild() {
      stopRequestsForBuild();
      bState.build = null;
      bState.analysis = null;
      bState.memory = null;
      bState.pobLab = null;
      bState.scenarios = null;
      bState.activeLabSkillGroup = null;
      bState.labDeferredUntilTown = false;
      bState.labLastRefreshedAt = null;
      bState.pendingLabRescan = false;
      pendingLabExplicitRefresh = false;
      clearShopperPlan();
      clearCoachDraftExtras();
      bState.freshnessConfirmedAt = 0;
      bState.pendingManualPrefs = {};
      bState.playstyle = createDefaultPlaystyle();
      bState.targetBuildInput = '';
      bState.targetBuildLabel = '';
      if ($('build-target-input')) $('build-target-input').value = '';
      bumpCalcRev();
      clearExportSelections();
      $('build-export-drawer')?.classList.add('hidden');
      syncPlaystyleControlsFromState();
      syncTargetUi();
      renderAll();
    }

    // Another save of this character finished first. Show that copy, so the next try builds on it.
    function adoptNewerSavedCopy({ currentBuild, currentAnalysis }) {
      const xmlChanged = (currentBuild.rawXml || '') !== (bState.build?.rawXml || '');
      bState.build = currentBuild;
      if (currentAnalysis) bState.analysis = currentAnalysis;
      if (xmlChanged) {
        bState.pobLab = null;
        bState.scenarios = null;
        bumpCalcRev();
      }
      renderAll();
    }

    // Makes a build that is already saved the loaded one. Resolves false when something newer was loaded meanwhile.
    async function adoptImportedBuild(build, analysis, { checkedInPobNow = false } = {}) {
      const loadSeq = ++savedBuildLoadSeq;
      const sameCharacter = isSameCharName(bState.build?.characterName, build.characterName);
      // A guide linked before any build was loaded has been waiting for this import. A guide that belongs to
      // another character's build has not.
      const waitingGuide = !bState.build && bState.targetBuildInput
        ? { input: bState.targetBuildInput, label: bState.targetBuildLabel }
        : null;
      const targetBox = $('build-target-input');
      const typedTarget = targetBox?.value.trim() || '';
      const keepTypedTarget = Boolean(typedTarget)
        && (!bState.build || (sameCharacter && typedTarget !== bState.targetBuildInput));
      stopRequestsForBuild();
      setPasteIdentityQuestion(null);
      bState.build = build;
      bState.analysis = analysis;
      bState.memory = null;
      if (!sameCharacter) intakeFormCharacter = null;
      renderCoachIntake();
      if (sameCharacter && bState.aiPlan) {
        const updatedTime = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        bState.shopperPlanStale = true;
        bState.aiPlan = { ...bState.aiPlan, staleAfterBuildUpdate: true };
        bState.planOutdatedCharNotice = `Your character (${build.characterName}) was updated at ${updatedTime} since this Shop & Generate Plan ran — recommendations below are preserved for reference, or click Re-Shop Now for fresh picks.`;
      } else {
        clearShopperPlan();
      }
      if (!sameCharacter) clearCoachDraftExtras();
      bState.pobLab = null;
      bState.scenarios = null;
      bState.activeLabSkillGroup = null;
      bState.pendingManualPrefs = {};
      bState.pendingGoalBaseline = null;
      bState.freshnessConfirmedAt = checkedInPobNow ? Date.now() : 0;
      bState.playstyle = createDefaultPlaystyle();
      bState.targetBuildInput = build.targetBuildInput || '';
      bState.targetBuildLabel = build.targetBuildLabel || '';
      if (targetBox && !keepTypedTarget) targetBox.value = bState.targetBuildInput;
      clearExportSelections();
      $('build-export-drawer')?.classList.add('hidden');
      if (api.pobLoadMemory) {
        try {
          const memory = await api.pobLoadMemory(build.characterName);
          if (savedBuildLoadSeq !== loadSeq) return false;
          bState.memory = withUnsavedChat(memory);
        } catch (err) {
          if (savedBuildLoadSeq !== loadSeq) return false;
          // Going on without the saved goals and chat would save defaults over them.
          clearCurrentBuild();
          showToast('Could Not Open Saved Build', err.message);
          return false;
        }
        if (bState.memory?.playstyle) {
          bState.playstyle = { ...createDefaultPlaystyle(), ...bState.memory.playstyle };
        }
      }
      bumpCalcRev();
      prunePlaystyleSkillSelectionForCurrentBuild();
      syncPlaystyleControlsFromState();
      syncTargetUi();
      renderAll({ resetChatScroll: !sameCharacter });
      onSavedBuildLoaded();
      if (waitingGuide && !bState.targetBuildInput) {
        await linkTargetGuide(waitingGuide.input, waitingGuide.label)
          .catch((err) => showToast('Target Guide Not Linked', err.message));
      }
      if (savedBuildLoadSeq !== loadSeq) return false;
      await refreshStatus();
      return savedBuildLoadSeq === loadSeq;
    }

    async function loadSavedBuildIfAny({ byHand = false } = {}) {
      if (!api.pobLoadBuild) return;
      const charHint = byHand ? '' : getActiveCharHint();
      // Once a character was known, "no character" means the log changed hands. The newest saved build may then
      // be somebody else's, so only the player may choose to open it.
      if (!charHint && !byHand && state.characterSeen) return;
      const request = ++savedBuildLoadSeq;
      const isCurrent = () => request === savedBuildLoadSeq && (byHand || getActiveCharHint() === charHint);
      try {
        const res = await api.pobLoadBuild(charHint);
        if (!isCurrent()) return;
        if (byHand && !res?.build) {
          showToast('No Saved Build Yet', 'Import your character from Path of Building 2 or paste a PoB2 code first.');
          return;
        }
        if (!res?.build || (charHint && !isSameCharName(res.build.characterName, charHint))) {
          clearCurrentBuild();
          if (!slimModeEnabled() || buildTabOpened) await refreshStatus();
          return;
        }
        if (res?.build) {
          const memory = api.pobLoadMemory ? await api.pobLoadMemory(res.build.characterName) : null;
          if (!isCurrent()) return;
          if (bState.build && bState.build.importedAt !== res.build.importedAt) clearCurrentBuild();
          stopRequestsForBuild();
          bState.build = res.build;
          bState.analysis = res.analysis;
          window.POE2_SYNC_POB_QUEST_BUFFS?.(res.build);
          bState.scenarios = null;
          bState.bundleSimB = null;
          bState.activeLabSkillGroup = null;
          bState.playstyle = createDefaultPlaystyle();
          bState.targetBuildInput = res.build.targetBuildInput || '';
          bState.targetBuildLabel = res.build.targetBuildLabel || '';
          bState.memory = withUnsavedChat(memory);
          if (bState.memory?.playstyle) {
            bState.playstyle = { ...createDefaultPlaystyle(), ...bState.memory.playstyle };
          }
          bumpCalcRev();
          prunePlaystyleSkillSelectionForCurrentBuild();
          syncPlaystyleControlsFromState();
          syncTargetUi();
          renderAll();
          if (!slimModeEnabled() || buildTabOpened) await refreshStatus();
          if (isCurrent() && bState.build?.rawXml && bState.engineStatus?.available) {
            runLocalPobLab({ forceRefreshAnoints: false, isAuto: true });
          }
        }
      } catch (err) {
        if (!isCurrent()) return;
        clearCurrentBuild();
        showToast('Could Not Open Saved Build', err.message);
      } finally {
        if (isCurrent()) onSavedBuildLoaded();
      }
    }

    function renderCharacterSummary() {
      const emptyEl = $('build-empty-state');
      const mainEl = $('build-main-content');
      if (!bState.build) {
        emptyEl?.classList.remove('hidden');
        mainEl?.classList.add('hidden');
        $('build-main-skill-banner')?.classList.add('hidden');
        return;
      }
      emptyEl?.classList.add('hidden');
      mainEl?.classList.remove('hidden');
      renderSnapshotNumbers();
      renderSkillPicker();
      renderEquippedGear();
    }

    function renderSnapshotNumbers() {
      const b = bState.build;
      const summaryEl = $('build-char-summary');
      if (!b || !summaryEl) return;
      const s = bState.scenarios?.unbuffed || b.stats || {};
      const resContext = getResistanceContext(getPobCharLevel());
      const actLabel = `${resContext.act ? `Act ${resContext.act}` : 'Endgame'} (${resContext.penalty}%)`;
      // PoB2 exports a build with the endgame penalty unless the player set another one there.
      const penaltyShift = !bState.scenarios && !b.liveResAdjusted && Number.isFinite(b.configResistancePenalty) ? resContext.penalty - b.configResistancePenalty : 0;
      const resCell = (label, field) => {
        const raw = s[field] == null ? NaN : Number(s[field]);
        const chaos = field === 'chaosRes';
        const cap = Math.max(raw, Number(s[field+'Max'] ?? 75));
        const val = chaos ? raw : Math.min(cap, raw + penaltyShift + (penaltyShift < 0 ? Math.max(0, Number(s[field+'OverCap']) || 0) : 0));
        const target = chaos ? (b.level >= 60 ? 20 : null) :
          resContext.target < 75 ? Math.min(resContext.target, cap) : cap;
        const known = Number.isFinite(val);
        const cls = !known || target == null ? '' : val < target ? 'warn' : 'ok';
        return `<div class="build-res-cell ${cls}"><div style="font-size:9.5px;opacity:0.8;">${label}</div><strong>${known ? Number(val) + '%' : '—'}</strong></div>`;
      };

      const importedAgo = b.importedAt ? localTimestamp(b.importedAt) : 'Just now';
      // An imported build without DPS has the average hit in a field of its own.
      const isHitOnly = !Number(s.combinedDps) && Number(s.averageHit) > 0;
      // PoB2 saves no damage for a Spell Totem and the like. That is no DPS of 0: the Lab can calculate it.
      const isDamageUnknown = !bState.scenarios && s.combinedDps != null && Number(s.combinedDps) === 0 && !isHitOnly;
      const unbuffedMetric = isHitOnly || s.primaryMetricLabel === 'Avg Hit' ? 'Unbuffed Avg Hit' : 'Unbuffed DPS';
      const selectedLabelsNow = getResolvedSelectedSkillLabels();
      const subtitleSkill = selectedLabelsNow.length ? selectedLabelsNow.join(', ') : (b.mainSkillName || 'Unknown');
      const isForOtherSkill = !bState.scenarios && b.mainSkillName && selectedLabelsNow.length && !selectedLabelsNow.includes(b.mainSkillName);
      const numbersNote = bState.scenarios && !isCurrent(bState.scenarios)
        ? `Outdated numbers: ${OUTDATED_WHY.toLowerCase()}. Click Refresh Lab for new ones.`
        : isDamageUnknown ? 'Your import has no damage number for this skill. Click Refresh Lab to calculate it.'
        : isForOtherSkill ? `The damage number comes from your import and is for ${b.mainSkillName}. Click Refresh Lab for your selected skill.` : '';
      summaryEl.innerHTML = `
        ${b.quickSwapPendingReimport ? `<div class="build-trap-warn" style="margin-bottom:6px;padding:4px 6px;border-radius:4px;">⚠ Quick Update saved as notes only — re-import PoB2 before relying on Lab, Shopper, or Coach simulations.</div>` : ''}
        <div class="build-char-title-row">
          <strong class="gold-text" style="font-size:13.5px;">${esc(b.characterName)}</strong>
          <span class="muted" style="font-size:10px;">${esc(importedAgo)}</span>
        </div>
        <div class="muted" style="font-size:11px;line-height:1.3;">
          Lvl ${b.level} ${esc(b.ascendClassName || b.className)} · <strong>${esc(subtitleSkill)}</strong> · ${b.passiveNodeCount || 0} pts
        </div>
        ${bState.scenarios?.unapplied?.length ? `<div class="build-trap-warn">⚠ ${esc(bState.scenarios.unapplied.join(' · '))}</div>` : ''}
        ${numbersNote ? `<div class="build-trap-warn" style="margin-top:4px;">⚠ ${esc(numbersNote)}</div>` : ''}
        <div class="build-stat-mini-grid">
          <div class="build-stat-tile"><span class="k">${esc(unbuffedMetric)}</span><span class="v">${isDamageUnknown ? 'Unknown' : fmtNum(isHitOnly ? s.averageHit : s.combinedDps)}</span></div>
          <div class="build-stat-tile"><span class="k">Effective HP</span><span class="v">${fmtNum(s.totalEhp)}</span></div>
          <div class="build-stat-tile"><span class="k">Life / ES</span><span class="v">${fmtNum(s.life)} / ${fmtNum(s.energyShield)}</span></div>
          <div class="build-stat-tile"><span class="k">Armour / Eva</span><span class="v">${fmtNum(s.armour)} / ${fmtNum(s.evasion)}</span></div>
        </div>
        <div class="build-res-strip" title="Act-adjusted resistances (${esc(actLabel)})">
          ${resCell('Fire', 'fireRes')}
          ${resCell('Cold', 'coldRes')}
          ${resCell('Light', 'lightningRes')}
          ${resCell('Chaos', 'chaosRes')}
        </div>
        <div class="muted" style="font-size:10px;display:flex;justify-content:space-between;gap:4px;flex-wrap:wrap;">
          <span>Spirit: <strong style="color:var(--text);">${fmtNum(s.spirit)}</strong></span>
          <span>${esc(actLabel)}</span>
        </div>
        <div class="muted" style="font-size:10px;">Max Hit P/F/C/L/Ch: <strong style="color:var(--text);">${fmtNum(s.physMaxHit)}/${fmtNum(s.fireMaxHit)}/${fmtNum(s.coldMaxHit)}/${fmtNum(s.lightningMaxHit)}/${s.chaosImmune ? 'Immune' : fmtNum(s.chaosMaxHit)}</strong></div>
      `;

      // Compact 3-row Scenarios breakdown + Per-Skill breakdown inside the Character card
      const scEl = $('build-scenarios-strip');
      if (scEl) {
        if (bState.scenarios?.mapping && bState.scenarios?.bossing) {
          const u = bState.scenarios.unbuffed || {};
          const m = bState.scenarios.mapping;
          const bo = bState.scenarios.bossing;
          const goal = bState.playstyle.farmingGoal;
          const activeSc = goal === 'mapping' ? m : bo;
          const mUnit = (x) => (x?.primaryMetricLabel === 'Avg Hit' ? 'Hit' : 'DPS');
          const perSkillHtml = Array.isArray(activeSc?.perSkill) && activeSc.perSkill.length > 1
            ? `
              <div class="build-perskill-mini">
                <div class="muted" style="font-size:9.5px;">Per-Skill (${goal === 'mapping' ? 'Mapping' : 'Bossing'}):</div>
                ${activeSc.perSkill.map((sk) => `
                  <div class="build-perskill-mini-row">
                    <span class="muted">${esc(sk.shortName || sk.skillName)}</span>
                    <strong>${fmtNum(sk.value)} ${esc(sk.metricLabel || 'DPS')}</strong>
                  </div>
                `).join('')}
              </div>
            `
            : '';
          scEl.innerHTML = `
            <div class="build-scenario-row">
              <span class="muted">Base (Unbuffed)</span>
              <span><strong>${fmtNum(u.combinedDps)}</strong> ${mUnit(u)} · <strong>${fmtNum(u.totalEhp)}</strong> EHP</span>
            </div>
            <div class="build-scenario-row ${goal === 'mapping' ? 'active-scenario' : ''}">
              <span class="gold-text">⚔ Mapping</span>
              <span><strong>${fmtNum(m.combinedDps)}</strong> ${mUnit(m)} · <strong>${fmtNum(m.totalEhp)}</strong> EHP</span>
            </div>
            <div class="build-scenario-row ${goal !== 'mapping' ? 'active-scenario' : ''}">
              <span class="gold-text">💀 Bossing</span>
              <span><strong>${fmtNum(bo.combinedDps)}</strong> ${mUnit(bo)} · <strong>${fmtNum(bo.totalEhp)}</strong> EHP</span>
            </div>
            ${perSkillHtml}
          `;
          scEl.classList.remove('hidden');
        } else {
          scEl.classList.add('hidden');
        }
      }
    }

    function renderSkillPicker() {
      const renderMainSkillBanner = () => {
        const banner = $('build-main-skill-banner');
        if (!banner || !bState.build) return;
        const selected = getResolvedSelectedSkillLabels();
        banner.classList.remove('hidden');
        if (!selected.length) {
          banner.classList.add('warn');
          banner.innerHTML = `
            <span><strong>⚠ Main Skill not selected for Shopper / PoB2 Lab.</strong> Select your main damage skill(s) under <strong>"Character Snapshot"</strong> (left panel) to unlock automated calculations — <strong>Build Coach</strong> already works anytime!</span>
            <button type="button" class="build-main-skill-jump">Select Main Skill ↘</button>
          `;
        } else {
          banner.classList.remove('warn');
          const label = selected.length > 1 ? 'Main Skills Selected' : 'Main Skill Selected';
          banner.innerHTML = `
            <span><strong class="gold-text">💎 ${label}:</strong> <strong>${esc(selected.join(', '))}</strong> <span class="muted">· Go to <strong>"Character Snapshot"</strong> (left panel) to change it or add more.</span></span>
            <button type="button" class="build-main-skill-jump">Change / Add ↘</button>
          `;
        }
        banner.querySelector('.build-main-skill-jump')?.addEventListener('click', () => {
          focusMainSkillPicker();
        });
        updateMainSkillGate();
      };

      const skillsEl = $('build-skills-strip');
      if (skillsEl) {
        const activeGroups = getEnabledSkillGroups();
        if (!activeGroups.length) {
          bState.playstyle.primarySkills = [];
          bState.playstyle.selectedSkillGroups = [];
          skillsEl.innerHTML = '<span class="muted small">No skills ready for the Lab. Import your updated skills from PoB2.</span>';
          renderMainSkillBanner();
        } else {
          const selectedGroupSet = new Set(getResolvedSelectedSkillGroups());
          skillsEl.innerHTML = `
            <div class="muted" style="font-size:10.5px;margin-bottom:4px;line-height:1.35;">Select your main damage skill(s) — <strong>only check skills that actually deal your main damage</strong>, not buffs, curses, or setup skills that trigger it.</div>
            ${activeGroups
              .map((sk) => {
                const nm = sk.activeSkill.name;
                const displayNm = sk.displayLabel || nm;
                const shownNm = getGroupLabel(displayNm, sk.index);
                const supps = (sk.supports || [])
                  .filter((g) => g.enabled)
                  .map((g) => esc(g.name))
                  .join(' · ');
                const isPrimary = selectedGroupSet.has(Number(sk.index));
                return `
                  <label class="rotation-skill-row">
                    <input type="checkbox" class="rotation-skill-chk" data-skill-name="${esc(displayNm)}" data-skill-group="${esc(sk.index)}" ${isPrimary ? 'checked' : ''} />
                    <div class="build-skill-row" style="flex:1;">
                      <strong>${esc(shownNm)}</strong>
                      <span class="muted small">(L${sk.activeSkill.level}${sk.activeSkill.quality ? ` / ${sk.activeSkill.quality}%q` : ''})</span>
                      ${supps ? `<span class="small"> → ${supps}</span>` : '<span class="muted small"> (no supports)</span>'}
                    </div>
                  </label>`;
              })
              .join('')}
          `;
          renderMainSkillBanner();
          skillsEl.querySelectorAll('.rotation-skill-chk').forEach((chk) => {
            chk.addEventListener('change', async () => {
              const checkedEls = Array.from(skillsEl.querySelectorAll('.rotation-skill-chk:checked'));
              const checkedNames = checkedEls.map((c) => c.dataset.skillName).filter(Boolean);
              const checkedGroups = checkedEls.map((c) => Number(c.dataset.skillGroup)).filter((n) => Number.isInteger(n) && n > 0);
              if (checkedGroups.length > 4) {
                chk.checked = false;
                showToast('Max 4 Main Damage Skills', 'Select up to 4 main damage-dealing skills.');
                return;
              }
              bState.playstyle.primarySkills = checkedNames;
              bState.playstyle.selectedSkillGroups = checkedGroups;
              bState.playstyle.selectedSkillEntries = checkedEls.map((c) => ({
                index: Number(c.dataset.skillGroup),
                name: c.dataset.skillName || '',
              })).filter((e) => Number.isInteger(e.index) && e.index > 0);
              bState.activeLabSkillGroup = checkedGroups[0] || null;
              pruneSupportSelections();
              const revNow = bumpCalcRev();
              logBuildAction('skill:toggle', { primarySkills: checkedNames, selectedSkillGroups: checkedGroups });
              renderMainSkillBanner();
              refreshAnalysis();
              if (checkedGroups.length > 0) {
                runLabAfterChange();
              } else {
                bState.pobLab = null;
                renderLabView();
                renderInstantAnalysisAndPlan();
              }
              await persistMemoryPatch({ playstyle: bState.playstyle });
              if (!slimModeEnabled() && checkedGroups.length > 0 && calcRev === revNow && bState.aiPlan && !bState.loadingPlan && bState.build?.rawXml && bState.engineStatus?.available) {
                const pinned = {
                  charName: bState.build.characterName,
                  importedAt: bState.build.importedAt,
                  rawXml: bState.build.rawXml,
                  playstyle: { ...bState.playstyle },
                  selectedSkillGroups: [...checkedGroups],
                  calcRev: revNow,
                };
                simulatePlanLiveListingsInLocalPob(bState.aiPlan, pinned).catch(() => {});
              }
            });
          });
        }
      }
    }

    function renderEquippedGear() {
      const b = bState.build;
      // Render collapsible Equipped Gear dropdown inside Character Snapshot so players can confirm imported gear at a glance
      const gearEl = $('build-gear-strip');
      const gearCountEl = $('build-gear-count');
      const gearDetailsEl = $('build-gear-details');
      if (gearEl) {
        const gearEntries = Object.entries(b.equipped || {})
          .filter(([, it]) => it && (it.name || it.baseType));
        const flasks = Array.isArray(b.flasks) ? b.flasks.filter((f) => f && (f.name || f.baseType)) : [];
        const charms = Array.isArray(b.charms) ? b.charms.filter((c) => c && (c.name || c.baseType)) : [];
        const jewels = Array.isArray(b.jewels) ? b.jewels.filter((j) => j && (j.name || j.baseType)) : [];
        const totalItems = gearEntries.length + flasks.length + charms.length + jewels.length;
        if (gearCountEl) gearCountEl.textContent = String(gearEntries.length);
        if (!totalItems) {
          if (gearDetailsEl) gearDetailsEl.open = true;
          gearEl.innerHTML = '<div class="build-gear-empty-warn">⚠ No gear imported yet. In Path of Building 2, click <strong>Items and Skills</strong> before <strong>Generate → Copy</strong>!</div>';
        } else {
          const rarityCls = (r) => {
            const rl = String(r || '').toLowerCase();
            if (rl === 'unique') return 'gear-rarity-unique';
            if (rl === 'rare') return 'gear-rarity-rare';
            if (rl === 'magic') return 'gear-rarity-magic';
            return 'gear-rarity-normal';
          };
          const dedupeExplicitMods = (it) => {
            const imps = Array.isArray(it.implicits) ? it.implicits : [];
            const allMods = Array.isArray(it.mods) ? it.mods : [];
            // Parser appends implicits first into mods — strip one occurrence per implicit so identical explicit affixes are preserved
            const remainingImps = [...imps];
            return allMods.filter((m) => {
              const idx = remainingImps.indexOf(m);
              if (idx >= 0) {
                remainingImps.splice(idx, 1);
                return false;
              }
              return true;
            });
          };
          const formatModsTip = (it) => {
            const lines = [];
            if (it.name) lines.push(it.name);
            if (it.baseType && it.baseType !== it.name) lines.push(it.baseType);
            if (Array.isArray(it.implicits) && it.implicits.length) lines.push(...it.implicits.map((m) => `[Imp] ${m}`));
            if (Array.isArray(it.runes) && it.runes.length) lines.push(...it.runes.map((m) => `[Rune] ${m}`));
            const explicits = dedupeExplicitMods(it);
            if (explicits.length) lines.push(...explicits);
            return lines.join('\n') || 'Equipped item';
          };
          const rows = [];
          if (!gearEntries.length) {
            rows.push('<div class="build-gear-empty-warn">⚠ 0 equipment slots imported — in PoB2, make sure to click <strong>Items and Skills</strong> before <strong>Generate → Copy</strong>!</div>');
          }
          for (const [slot, it] of gearEntries) {
            const displayName = it.name && it.baseType && it.name !== it.baseType
              ? `${it.name} (${it.baseType})`
              : (it.name || it.baseType);
            rows.push(`<div class="build-gear-row" title="${esc(formatModsTip(it))}">
              <span class="build-gear-slot">${esc(slot)}</span>
              <span class="build-gear-name ${rarityCls(it.rarity)}">${esc(displayName)}</span>
            </div>`);
          }
          if (flasks.length) {
            rows.push(`<div class="build-gear-row"><span class="build-gear-slot">Flasks</span><span class="muted">${esc(flasks.map((f) => f.name || f.baseType).join(', '))}</span></div>`);
          }
          if (charms.length) {
            rows.push(`<div class="build-gear-row"><span class="build-gear-slot">Charms</span><span class="muted">${esc(charms.map((c) => c.name || c.baseType).join(', '))}</span></div>`);
          }
          if (jewels.length) {
            rows.push(`<div class="build-gear-row"><span class="build-gear-slot">Jewels</span><span class="muted">${jewels.length} socketed</span></div>`);
          }
          gearEl.innerHTML = `<div class="muted" style="font-size:10px;margin-bottom:3px;">Hover any item to inspect its imported mods:</div>${rows.join('')}`;
        }
      }
    }

    function wireAskTriggers(rootEl) {
      if (!rootEl) return;
      rootEl.querySelectorAll('.build-ask-trigger').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (!bState.build) {
            showToast('Import Character First', 'Import your character before asking Build Coach.');
            return;
          }
          attachChipToCoach({
            type: btn.dataset.chipType || 'Rec',
            label: btn.dataset.tag || 'Upgrade',
            detail: btn.dataset.detail || '',
            slot: btn.dataset.slot || '',
            itemText: btn.dataset.itemText || '',
            calcRev: btn.dataset.calcRev ? Number(btn.dataset.calcRev) : undefined,
          });
        });
      });
    }

    function renderLabView() {
      const el = $('build-lab-content');
      if (!el) return;
      if (bState.loadingLab) {
        el.innerHTML = '<div class="build-card small muted" style="text-align:center;padding:18px;">⚙️ Running your local Path of Building 2 1.0 engine (testing compatible Support Gems, Passive Tree paths, Ascendancies, Top 20 Anointments & Stat Weights — $0 AI cost)...</div>';
        return;
      }

      const lab = bState.pobLab;
      const a = bState.analysis;
      const isLabCurrent = isCurrent(lab);
      if (bState.build && !hasSelectedMainSkills()) {
        el.innerHTML = `
          <div class="build-card" style="padding:18px;text-align:center;border-color:rgba(248,113,113,0.55);background:rgba(239,68,68,0.08);">
            <strong style="color:#fca5a5;font-size:13.5px;">⚠ Select Your Main Damage Skill(s) First</strong>
            <div class="small muted" style="max-width:560px;margin:6px auto 12px;line-height:1.5;">
              Go to <strong style="color:#f5d48e;">Character Snapshot → 💎 Main Damage Skill(s)</strong> on the left panel and check the skill(s) that actually deal your main damage (up to 4). Once selected, PoB2 Lab, Upgrade Shopper, Quick Help, and Build Coach will calculate exact per-skill DPS upgrades!
            </div>
            <button type="button" id="build-lab-select-skill-btn" class="btn btn-primary btn-sm">💎 Select Main Skill(s) Now ↙</button>
          </div>
        `;
        $('build-lab-select-skill-btn')?.addEventListener('click', () => focusMainSkillPicker());
        updateMainSkillGate();
        return;
      }
      if (!lab) {
        const fallbackBlocks = [];
        if (a?.bottlenecks?.length) {
          fallbackBlocks.push(`
            <div class="build-card">
              <div class="build-card-title">⚡ Quick Build Check</div>
              ${a.bottlenecks.map((bn) => `
                <div class="build-lab-row">
                  <div><strong>${esc(bn.title)}</strong><div class="small muted">${esc(bn.detail)}</div></div>
                  <button class="btn btn-secondary btn-sm build-ask-trigger" data-chip-type="Bottleneck" data-tag="${esc(bn.title)}" data-detail="${esc(bn.detail)}">💬 Ask Build Coach</button>
                </div>
              `).join('')}
            </div>
          `);
        }
        const canRunLab = Boolean(bState.engineStatus?.available && bState.build?.rawXml);
        fallbackBlocks.push(`
          <div class="build-card" style="padding:14px;text-align:center;">
            <strong class="gold-text">${canRunLab ? 'No PoB2 Lab Numbers for This Build Yet' : 'Unlock Instant Local Path of Building 2 Math ($0 AI Cost)'}</strong>
            <div class="small muted" style="margin-top:4px;">
              ${slimModeEnabled() ? 'Slim Mode pauses automatic Lab runs. Click Refresh Lab to calculate now.' : !bState.engineStatus?.available
                ? 'Install Path of Building 2 using the gold button above to run local support gem rankings, passive path efficiency, top 20 anointments, and live trade item simulations!'
                : canRunLab
                ? 'Your saved build is ready. Click <strong>🔄 Refresh Lab</strong> above to calculate it.'
                : 'Click <strong>Update Character Sheet (Opens PoB)</strong> once (or paste a fresh PoB2 code) so PoE2 Companion saves your full build tree for instant local calculations!'}
            </div>
          </div>
        `);
        el.innerHTML = fallbackBlocks.join('');
        wireAskTriggers(el);
        return;
      }

      const sg = lab.supportGems || {};
      const maxTier = Number(bState.playstyle?.maxSupportTier || 0);
      const matchesTier = (g) => {
        if (!maxTier || maxTier <= 0) return true;
        if (g?.lineage) return true;
        const t = Number(g?.tier || 0);
        return t <= maxTier;
      };
      const allNormalSupps = sg.availableNow || [];
      const normalSupps = allNormalSupps.filter(matchesTier).slice(0, 10);
      const hiddenHigherTierCount = maxTier > 0 ? allNormalSupps.filter((g) => !matchesTier(g)).length : 0;
      const synergySupps = (sg.synergySupports || []).filter(matchesTier).slice(0, 5);
      const lineageSupps = (sg.lineageSupports || []).slice(0, 5);
      const utilitySupps = (sg.utilityOptions || []).filter(matchesTier).slice(0, 6);
      const additionalSkills = Array.isArray(lab.additionalSkillSupports) ? lab.additionalSkillSupports.slice(0, 3) : [];
      const mechProf = lab.mechanicProfile || null;
      const mechDiagnostics = [
        ...(Array.isArray(lab.warnings) ? lab.warnings : []).map((title) => ({ severity: 'high', title, detail: 'Path of Building 2 says this about the build you imported.' })),
        ...(Array.isArray(mechProf?.diagnostics) ? mechProf.diagnostics : []),
      ];
      const nextPassives = (lab.nextPassives || []).slice(0, 10);
      const keptPassives = new Set((bState.memory?.habitNotes || []).filter(row=>row?.status==='active' && row.entityKind==='passive')
        .map(row=>String(row.entityName || '').trim().toLowerCase()));
      const respecWins = (lab.respecWins || []).filter(row=>!keptPassives.has(String(row?.name || row?.nodeName || '').trim().toLowerCase()));
      const explainedQuiet = Array.isArray(lab.explainedQuietPassives) ? lab.explainedQuietPassives : [];
      const noDmgWarning = lab.mainSkillNoDamageWarning || '';
      const ascOrder = lab.ascendancyOrder || [];
      const activeLeagueForLab = getCurrentLeague();
      const rawLabAnoints = (lab.anointments || []).slice(0, 20);
      const anointsNeedReprice = rawLabAnoints.some((an) =>
        (an?.pricedLeague && an.pricedLeague !== activeLeagueForLab) ||
        (Number(an?.pricedAt || 0) > 0 && (Date.now() - Number(an.pricedAt)) >= EMOTION_PRICES_TTL_MS)
      );
      const anoints = anointsNeedReprice ? priceAnointments(rawLabAnoints) : rawLabAnoints;
      if (anointsNeedReprice || rawLabAnoints.some((an) => !an.pricedAt && an.emotions?.length)) priceLabAnointsLater();
      if (anointsNeedReprice) {
        // Persist repriced/expired-stripped anointments back onto shared Lab data so Quick Help & Coach never see expired prices!
        lab.anointments = anoints;
        if (bState.pobLab && bState.pobLab === lab) {
          bState.pobLab = { ...bState.pobLab, anointments: anoints };
        }
      }
      const statWeights = (lab.statWeights || []).slice(0, 8);
      const jewelPriority = (lab.jewelPriority || []).slice(0, 6);

      // Identify Best Budget Anoint (< 25 ex) vs Best Overall Anoint
      const safeAnoints = anoints.filter((x) => !x.warnings?.length);
      const budgetAnoint = safeAnoints.find((x) => x.totalEx != null && x.totalEx <= 25);
      const topAnoint = safeAnoints[0];
      const anointCachedNote = bState.memory?.cachedAnointmentsAt
        ? `Calculated ${new Date(bState.memory.cachedAnointmentsAt).toLocaleDateString()}. Refresh Lab calculates them again after a change of build, skills or settings.`
        : 'Refresh Lab calculates them again after a change of build, skills or settings.';

      const activeSkillName = sg.mainSkill || bState.build?.mainSkillName || 'Main Skill';
      hideActiveGemTooltip();
      bState.supportGemCatalog.clear();

      const renderTierBadge = (g, isLineage = false) => {
        if (isLineage || g?.lineage) {
          return '<span class="gem-tier-pill tier-lineage" title="Endgame Chase Lineage Support Gem">Lineage</span>';
        }
        const t = Number(g?.tier || 0);
        if (t >= 1 && t <= 5) {
          return `<span class="gem-tier-pill tier-${t}" title="Uncut Support Gem Tier ${t}">T${t}</span>`;
        }
        return '';
      };

      const primaryGroupIdx = Number.isInteger(Number(sg.socketGroupIndex)) && Number(sg.socketGroupIndex) > 0
        ? Number(sg.socketGroupIndex)
        : (Number.isInteger(Number(lab.socketGroupIndex)) && Number(lab.socketGroupIndex) > 0 ? Number(lab.socketGroupIndex) : undefined);

      const activeSkillLabel = getGroupLabel(activeSkillName, primaryGroupIdx);
      const formatReplaces = (row) => (row.replaces ? `replace ${row.replaces} with ${row.name}` : '');
      const formatForSkill = (row) => (row.forSkill ? `for ${row.forSkill}` : '');
      const joinParts = (...parts) => parts.filter(Boolean).join(' · ');
      const renderHint = (text) => (text ? `<div class="muted" style="font-size:10.5px;padding-left:20px;">${esc(text.charAt(0).toUpperCase() + text.slice(1))}</div>` : '');

      const shownSupportKeys = new Set();
      const renderSuppRow = (g, isLineage = false, skillLabelOverride = '', groupIndexOverride = undefined) => {
        const targetSkillLabel = skillLabelOverride || activeSkillName;
        const targetGroupIdx = Number.isInteger(Number(groupIndexOverride)) && Number(groupIndexOverride) > 0
          ? Number(groupIndexOverride)
          : (skillLabelOverride ? undefined : primaryGroupIdx);
        const gKey = String(g.name || '').toLowerCase();
        const shownSkillLabel = getGroupLabel(targetSkillLabel, targetGroupIdx);
        const key = `${targetSkillLabel.toLowerCase()}::${targetGroupIdx || 0}::${gKey}`;
        shownSupportKeys.add(key);
        bState.supportGemCatalog.set(key, g);
        const checked = bState.exportSelections.supports.has(key) ? 'checked' : '';
        const suppMetric = g.metricLabel || 'DPS';
        const tierLabel = isLineage || g?.lineage ? 'Lineage' : (Number(g?.tier) > 0 ? `Tier ${g.tier}` : '');
        const note = `${tierLabel ? `[${tierLabel}] ` : ''}${fmtDelta(g.dpsDeltaPct)} ${suppMetric} on ${shownSkillLabel}${[formatReplaces(g), g.synergyReason, ...(g.warnings || [])].filter(Boolean).map((part) => ` · ${part}`).join('')}`;
        const manaNum = Number(g.manaCostDelta || 0);
        const manaStr = manaNum > 0 ? `+${manaNum}` : manaNum < 0 ? `${manaNum}` : '0';
        const manaColor = manaNum > 0 ? 'color:#fbbf24;' : manaNum < 0 ? 'color:#86efac;' : 'color:var(--muted);';
        return `
        <div class="build-lab-row-compact">
          <div class="build-supp-row-grid">
            <div style="display:flex;align-items:flex-start;gap:6px;min-width:0;">
              <input type="checkbox" class="export-select-chk" style="margin-top:2px;" data-exp-kind="supports" data-exp-key="${esc(key)}" data-exp-name="${esc(g.name)}" data-exp-target-skill="${esc(targetSkillLabel)}" data-exp-target-group-index="${esc(targetGroupIdx || '')}" data-exp-tier="${Number(g.tier) || 0}" data-exp-lineage="${isLineage || g?.lineage ? '1' : '0'}" data-exp-replaces="${esc(g.replaces || '')}" data-exp-note="${esc(note)}" ${checked} title="Check to Ask Build Coach or Export to Build" />
              <div style="display:flex;flex-direction:column;min-width:0;line-height:1.22;">
                <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                  <strong class="gem-name-tip" data-gem-key="${esc(key)}" title="Hover or click to view full gem tooltip">${esc(g.name)}</strong>
                  ${renderTierBadge(g, isLineage)}
                  ${Number(g.levelRequirement) > 0 ? `<span class="pill" style="font-size:9.5px;padding:0 5px;">Level ${Number(g.levelRequirement)}</span>` : ''}
                  ${g.synergyReason ? '<span class="pill" style="font-size:9.5px;padding:0 5px;border-color:rgba(247,217,150,0.6);color:#f7d996;">Charge Synergy</span>' : ''}
                </div>
                <span class="muted" style="font-size:10px;">For: ${esc(shownSkillLabel)}</span>
              </div>
            </div>
            <div class="build-supp-mana-col" style="${manaColor}">${esc(manaStr)}</div>
            <div class="build-supp-dps-col">
              <span class="pob-delta-pill">${fmtDelta(g.dpsDeltaPct)} ${esc(suppMetric)}</span>
            </div>
          </div>
          ${renderHint(formatReplaces(g))}
          ${g.synergyReason ? `<div class="small" style="padding-left:20px;color:#fde68a;font-size:10.5px;">⚡ ${esc(g.synergyReason)}</div>` : ''}
          ${g.warnings?.length ? `<div class="build-trap-warn" style="padding-left:20px;">⚠ ${esc(g.warnings.join(' · '))}</div>` : ''}
        </div>
      `;
      };

      // A loss is shown as clearly as a gain.
      const deltaPill = (pct, label, cls = '') => (Math.abs(pct) > 0.2 ? `<span class="pob-delta-pill ${pct < 0 ? 'warn' : cls}">${fmtDelta(pct)} ${esc(label)}</span>` : '');

      const bestNextMoves = [];
      // With the best supports in every socket, each swap loses damage.
      const betterSupps = normalSupps.filter((g) => g.dpsDeltaPct > 0);
      const topSafeSupp = betterSupps.find((g) => !g.warnings?.length) || betterSupps[0];
      if (topSafeSupp) {
        const tTxt = Number(topSafeSupp.tier) > 0 ? ` [T${topSafeSupp.tier}]` : '';
        bestNextMoves.push(`<strong>Support (${esc(activeSkillLabel)}):</strong> ${esc(topSafeSupp.name)}${tTxt} (${esc(joinParts(`${fmtDelta(topSafeSupp.dpsDeltaPct)} ${topSafeSupp.metricLabel || 'DPS'}`, formatReplaces(topSafeSupp)))})`);
      }
      const deltaText = (pct, label) => (Math.abs(pct) > 0.2 ? `${fmtDelta(pct)} ${label}` : '');
      if (nextPassives[0] && !nextPassives[0].warnings?.length) bestNextMoves.push(`<strong>Next Passive:</strong> ${esc(nextPassives[0].name)} (${esc(joinParts(`${nextPassives[0].points} pts`, deltaText(nextPassives[0].dpsDeltaPct, nextPassives[0].metricLabel === 'Avg Hit' ? 'Avg Hit' : 'DPS'), deltaText(nextPassives[0].ehpDeltaPct, 'EHP'), formatForSkill(nextPassives[0])))})`);
      if (budgetAnoint || topAnoint) {
        const pick = budgetAnoint || topAnoint;
        bestNextMoves.push(`<strong>Anoint:</strong> ${esc(pick.name)} (${esc(joinParts(pick.costLabel, formatForSkill(pick), formatReplaces(pick)))})`);
      }

      const isLabOpen = (sec) => Boolean(bState.labOpenSections?.[sec]);

      el.innerHTML = `
        ${isLabCurrent ? '' : `<div class="shopper-warn-bar">⚠ Outdated: ${OUTDATED_WHY.toLowerCase()}. Click <strong>Refresh Lab</strong> for new numbers.</div>`}
        ${bestNextMoves.length ? `
          <div class="build-summary-banner">
            <strong class="gold-text">⭐ Best Next Moves (Calculated by Your Local PoB2)</strong>
            <div class="small" style="margin-top:3px;">${bestNextMoves.join(' &nbsp;·&nbsp; ')}</div>
          </div>
        ` : ''}
        ${mechDiagnostics.length ? `
          <details class="build-card lab-section-details" data-lab-sec="mech" style="border-color:rgba(247,217,150,0.45);" ${isLabOpen('mech') ? 'open' : ''}>
            <summary class="lab-section-summary">
              <div class="build-card-title" style="margin:0;">🔍 Build Mechanics &amp; Sustain Checks (${mechDiagnostics.length})</div>
              <div style="display:flex;align-items:center;gap:8px;">
                <span class="muted" style="font-size:10px;">Charges, Mana, Accuracy &amp; Defense Layers</span>
                <span class="lab-section-caret">▾</span>
              </div>
            </summary>
            <div class="lab-section-body">
              ${mechDiagnostics.map((dg) => `
                <div class="build-lab-row" style="align-items:flex-start;gap:8px;">
                  <div style="min-width:0;">
                    <strong style="color:${dg.severity === 'high' ? '#fca5a5' : dg.severity === 'medium' ? '#fde68a' : '#f7d996'};">${dg.severity === 'high' ? '⚠ ' : '⚡ '}${esc(dg.title)}</strong>
                    <div class="small muted" style="line-height:1.35;">${esc(dg.detail)}</div>
                  </div>
                  <button class="btn btn-secondary btn-sm build-ask-trigger" style="flex:0 0 auto;" data-chip-type="Mechanic Check" data-calc-rev="${lab.calcRev}" data-tag="${esc(dg.title)}" data-detail="${esc(dg.detail)}">💬 Ask Build Coach</button>
                </div>
              `).join('')}
            </div>
          </details>
        ` : ''}
        <div class="build-lab-grid">
          <!-- CARD 1: SUPPORT GEMS -->
          <details class="build-card lab-section-details" data-lab-sec="supports" ${isLabOpen('supports') ? 'open' : ''}>
            <summary class="lab-section-summary">
              <div class="build-card-title" style="margin:0;">💎 Best Support Gems — ${esc(activeSkillLabel)}</div>
              <div style="display:flex;align-items:center;gap:8px;">
                <label class="gem-tier-filter-label" title="Path of Building does not know when you can use a support. Choose the highest Uncut Support Gem Tier you can use right now.">
                  <span>Max Gem Tier:</span>
                  <select id="build-lab-tier-filter" class="gem-tier-filter-select">
                    <option value="0" ${maxTier === 0 ? 'selected' : ''}>All Tiers (T1–T5)</option>
                    <option value="1" ${maxTier === 1 ? 'selected' : ''}>Tier 1 Only</option>
                    <option value="2" ${maxTier === 2 ? 'selected' : ''}>Up to Tier 2</option>
                    <option value="3" ${maxTier === 3 ? 'selected' : ''}>Up to Tier 3</option>
                    <option value="4" ${maxTier === 4 ? 'selected' : ''}>Up to Tier 4</option>
                    <option value="5" ${maxTier === 5 ? 'selected' : ''}>Up to Tier 5</option>
                  </select>
                </label>
                <span class="lab-section-caret">▾</span>
              </div>
            </summary>
            <div class="lab-section-body">
              <div class="small muted" style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                <span>Equipped: ${esc((sg.currentSupports || []).join(', ') || 'None')}</span>
                <span style="font-size:10px;">Hover/click gem name for tooltip</span>
              </div>
              <div class="small gold-text" style="margin-top:5px;"><strong>Normal Supports${maxTier > 0 ? ` (Max Tier ${maxTier})` : ''}</strong>${hiddenHigherTierCount > 0 ? ` <span class="muted" style="font-weight:400;">(${hiddenHigherTierCount} higher-tier hidden)</span>` : ''}</div>
              <div class="build-supp-col-header">
                <span>Support Gem</span>
                <span style="text-align:center;">Mana Cost Change</span>
                <span style="text-align:right;">DPS Change</span>
              </div>
              ${normalSupps.length ? normalSupps.map((g) => renderSuppRow(g, false)).join('') : `<div class="small muted">${maxTier > 0 ? `No Tier 1–${maxTier} damage upgrades found — try widening Max Gem Tier above.` : 'No compatible upgrades found for current weapon/skill setup.'}</div>`}
              ${synergySupps.length ? `
                <div class="small gold-text" style="margin-top:8px;"><strong>⚡ Charge / Infusion Synergy Supports (Weigh vs. Raw DPS)</strong></div>
                ${synergySupps.map((g) => renderSuppRow(g, false)).join('')}
              ` : ''}
              ${additionalSkills.length ? additionalSkills.map((sub) => {
                const subAvail = (sub.availableNow || []).filter(matchesTier).slice(0, 6);
                const subSyn = (sub.synergySupports || []).filter(matchesTier).slice(0, 3);
                return `
                <details style="margin-top:7px;">
                  <summary class="small gold-text" style="cursor:pointer;">🎯 Also Checked: ${esc(getGroupLabel(sub.mainSkill, sub.socketGroupIndex))} Top Supports (${subAvail.length})</summary>
                  <div class="small muted" style="margin:3px 0;">Equipped: ${esc((sub.currentSupports || []).join(', ') || 'None')}</div>
                  ${subAvail.length ? subAvail.map((g) => renderSuppRow(g, false, sub.mainSkill, sub.socketGroupIndex)).join('') : `<div class="small muted">${maxTier > 0 ? `No Tier 1–${maxTier} supports found for ${esc(sub.mainSkill)}.` : `No compatible support upgrades found for ${esc(sub.mainSkill)}.`}</div>`}
                  ${subSyn.map((g) => renderSuppRow(g, false, sub.mainSkill, sub.socketGroupIndex)).join('')}
                </details>
              `;
              }).join('') : ''}
              ${utilitySupps.length ? `
                <details style="margin-top:5px;">
                  <summary class="small gold-text" style="cursor:pointer;">⚡ Utility / Crowd Control / Clear Feel Options (${utilitySupps.length})</summary>
                  ${utilitySupps.map((g) => renderSuppRow(g, false)).join('')}
                </details>
              ` : ''}
              ${lineageSupps.length ? `
                <details style="margin-top:5px;">
                  <summary class="small gold-text" style="cursor:pointer;">👑 Endgame Chase Lineage Supports (${lineageSupps.length})</summary>
                  ${lineageSupps.map((g) => renderSuppRow(g, true)).join('')}
                </details>
              ` : ''}
            </div>
          </details>

          <!-- CARD 2: NEXT PASSIVES, RESPEC WINS & ASCENDANCY -->
          <details class="build-card lab-section-details" data-lab-sec="passives" ${isLabOpen('passives') ? 'open' : ''}>
            <summary class="lab-section-summary">
              <div class="build-card-title" style="margin:0;">🌳 Best Next Passive Skills (Value Per Point)</div>
              <div style="display:flex;align-items:center;gap:8px;">
                <span class="muted" style="font-size:10px;">Check any → Ask Coach or Export above</span>
                <span class="lab-section-caret">▾</span>
              </div>
            </summary>
            <div class="lab-section-body">
              ${nextPassives.length ? nextPassives.map((n) => {
                const pKey = String(n.name || '').toLowerCase();
                const pChecked = bState.exportSelections.passives.has(pKey) ? 'checked' : '';
                const nMetric = n.metricLabel === 'Avg Hit' ? 'Avg Hit' : 'DPS';
                const pNote = joinParts(`${n.points} pts`, `${fmtDelta(n.dpsDeltaPct)} ${nMetric} / ${fmtDelta(n.ehpDeltaPct)} EHP`, formatForSkill(n));
                return `
                <div class="build-lab-row-compact">
                  <div class="build-lab-row-top">
                    <label class="export-check-label" style="min-width:0;">
                      <input type="checkbox" class="export-select-chk" data-exp-kind="passives" data-exp-key="${esc(pKey)}" data-exp-name="${esc(n.name)}" data-exp-node-id="${esc(n.id || n.nodeId || '')}" data-exp-note="${esc(pNote)}" ${pChecked} title="Check to Ask Build Coach or Export to Build" />
                      <strong>${esc(n.name)}</strong>
                      <span class="muted" style="font-size:10px;">(${n.points}pt${n.points === 1 ? '' : 's'}${n.forSkill ? ` · ${esc(formatForSkill(n))}` : ''})</span>
                    </label>
                    <div class="build-lab-metrics">
                      ${deltaPill(n.dpsDeltaPct, `${nMetric} (${n.dpsPerPoint}%/pt)`)}
                      ${deltaPill(n.ehpDeltaPct, 'EHP', 'neutral')}
                    </div>
                  </div>
                  ${n.warnings?.length ? `<div class="warn">${esc(n.warnings.join(' '))}</div>` : ''}
                  ${n.stats?.length ? `<div class="muted" style="font-size:10.5px;padding-left:20px;">${esc(n.stats.slice(0, 2).join(' · '))}</div>` : ''}
                </div>
              `;
              }).join('') : '<div class="small muted">No nearby reachable notables found within 8 points.</div>'}
              ${noDmgWarning ? `<div class="warn" style="margin-top:6px;">${esc(noDmgWarning)}</div>` : ''}
              ${respecWins.length ? `
                <div class="small gold-text" style="margin-top:6px;"><strong>♻️ Respec Candidates (Lowest Value Allocated)</strong></div>
                ${respecWins.map((r) => {
                  const rKey = String(r.name || '').toLowerCase();
                  const rChecked = bState.exportSelections.respecs.has(rKey) ? 'checked' : '';
                  const rMetric = r.metricLabel === 'Avg Hit' ? 'Avg Hit' : 'DPS';
                  const rLoss = `${fmtDelta(-r.dpsLossPct)} ${rMetric} / ${fmtDelta(-r.ehpLossPct)} EHP`;
                  const rFrees = r.points > 0 ? `frees ${r.points} point${r.points === 1 ? '' : 's'}${r.points > 1 ? ' with the passives behind it' : ''}` : '';
                  const rNote = r.needsPlayerConfirmation
                    ? `Ask first (no measurable effect found): ${joinParts(rLoss, rFrees)}`
                    : `Respec candidate: ${joinParts(rLoss, rFrees)}`;
                  return `
                  <div class="build-lab-row">
                    <label class="export-check-label">
                      <input type="checkbox" class="export-select-chk" data-exp-kind="respecs" data-exp-key="${esc(rKey)}" data-exp-name="${esc(r.name)}" data-exp-node-id="${esc(r.id || r.nodeId || '')}" data-exp-note="${esc(rNote)}" ${rChecked} />
                      <strong>${esc(r.name)}</strong>
                    </label>
                    <span class="muted" style="font-size:10.5px;">${esc(joinParts(rLoss, rFrees, r.needsPlayerConfirmation ? 'ask player why first' : ''))}</span>
                  </div>`;
                }).join('')}
              ` : ''}
              ${explainedQuiet.length ? `
                <details style="margin-top:5px;">
                  <summary class="small muted" style="cursor:pointer;">Explained Quiet &amp; Bridge Passives (${explainedQuiet.length})</summary>
                  ${explainedQuiet.slice(0, 12).map((q) => `
                    <div class="build-lab-row">
                      <strong>${esc(q.name)}</strong>
                      <span class="muted" style="font-size:10.5px;">${esc(q.zeroReasonDetail || q.zeroReason || 'Explained')}</span>
                    </div>
                  `).join('')}
                </details>
              ` : ''}
              ${ascOrder.length ? `
                <details style="margin-top:5px;">
                  <summary class="small gold-text" style="cursor:pointer;">🏛️ Next Ascendancy Notables (${ascOrder.length})</summary>
                  ${ascOrder.map((an) => {
                    const aKey = String(an.name || '').toLowerCase();
                    const aChecked = bState.exportSelections.ascendancy.has(aKey) ? 'checked' : '';
                    const aNeeds = joinParts(
                      an.pointsNeeded > 0 ? `needs ${an.pointsNeeded} point${an.pointsNeeded === 1 ? '' : 's'}` : '',
                      an.requires?.length ? `take ${an.requires.join(', ')} first` : '',
                      an.chooseOne ? 'choose-one passive: only one of its options can be taken' : '',
                    );
                    const aNote = joinParts(`${an.ascendancy}: ${fmtDelta(an.dpsDeltaPct)} DPS / ${fmtDelta(an.ehpDeltaPct)} EHP`, aNeeds);
                    return `
                    <div class="build-lab-row">
                      <label class="export-check-label">
                        <input type="checkbox" class="export-select-chk" data-exp-kind="ascendancy" data-exp-key="${esc(aKey)}" data-exp-name="${esc(an.name)}" data-exp-node-id="${esc(an.id || an.nodeId || '')}" data-exp-note="${esc(aNote)}" ${aChecked} />
                        <strong>${esc(an.name)}</strong> <span class="muted" style="font-size:10px;">(${esc(an.ascendancy)})</span>
                        ${renderHint(aNeeds)}
                      ${an.warnings?.length ? `<span class="warn">${esc(an.warnings.join(" "))}</span>` : ""}
                      </label>
                      <div class="build-lab-metrics">
                        <span class="pob-delta-pill">${fmtDelta(an.dpsDeltaPct)} DPS</span>
                        ${deltaPill(an.ehpDeltaPct, 'EHP', 'neutral')}
                      </div>
                    </div>
                  `;
                  }).join('')}
                </details>
              ` : ''}
            </div>
          </details>
        </div>

        <!-- CARD 3: TOP 20 AMULET ANOINTMENTS TIER LIST (COLLAPSIBLE SECTION + COMPACT ROW DROPDOWNS!) -->
        <details class="build-card lab-section-details" data-lab-sec="anoints" ${isLabOpen('anoints') ? 'open' : ''}>
          <summary class="lab-section-summary">
            <div class="build-card-title" style="margin:0;">📿 Top ${anoints.length} Amulet Anointments Tier List</div>
            <div style="display:flex;align-items:center;gap:8px;">
              <span class="muted" style="font-size:10.5px;">${esc(anointCachedNote)}</span>
              <span class="lab-section-caret">▾</span>
            </div>
          </summary>
          <div class="lab-section-body">
            ${anoints.length ? anoints.map((an, idx) => {
              const isTop = topAnoint && an.name === topAnoint.name;
              const isBudget = budgetAnoint && an.name === budgetAnoint.name;
              const anKey = String(an.name || '').toLowerCase();
              const anChecked = bState.exportSelections.anoints.has(anKey) ? 'checked' : '';
              const anSwap = joinParts(formatForSkill(an), formatReplaces(an));
              const anNote = `${fmtDelta(an.dpsDeltaPct)} DPS / ${fmtDelta(an.ehpDeltaPct)} EHP${anSwap ? ` ${anSwap}` : ''} | Cost: ${an.costLabel} | ${(an.stats || []).join('; ')}`;
              return `
                <details class="anoint-dropdown">
                  <summary>
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                      <input type="checkbox" class="export-select-chk" data-exp-kind="anoints" data-exp-key="${esc(anKey)}" data-exp-name="${esc(an.name)}" data-exp-note="${esc(anNote)}" ${anChecked} title="Check to Ask Build Coach" />
                      <strong>#${idx + 1} ${esc(an.name)}</strong>
                      ${an.warnings?.length ? `<span class="warn">${esc(an.warnings.join(" "))}</span>` : ""}
                      ${isTop ? '<span class="badge badge-gold">👑 Best Overall</span>' : ''}
                      ${an.replaces ? `<span class="muted" style="font-size:10px;">replaces ${esc(an.replaces)}</span>` : ''}
                      ${isBudget ? '<span class="pob-delta-pill">💰 Best Budget</span>' : ''}
                      ${deltaPill(an.dpsDeltaPct, 'DPS')}
                      ${deltaPill(an.ehpDeltaPct, 'EHP', 'neutral')}
                    </div>
                    <div style="display:flex;align-items:center;gap:6px;">
                      <span class="gold-text small">${esc(an.costLabel || '')}</span>
                      <span class="muted small">▾</span>
                    </div>
                  </summary>
                  <div class="anoint-dropdown-body">
                    ${anSwap ? `<div>${esc(anSwap.charAt(0).toUpperCase() + anSwap.slice(1))}</div>` : ''}
                    <div><strong>Emotions:</strong> ${esc((an.emotionDetails || []).map((e) => `${e.fullName}${e.ex != null ? ` (${e.ex} ex)` : ''}`).join(' + ') || (an.emotions || []).join(' + '))}</div>
                    ${an.stats?.length ? `<div class="muted" style="margin-top:3px;">${an.stats.map(esc).join('<br/>')}</div>` : ''}
                  </div>
                </details>
              `;
            }).join('') : '<div class="small muted">No anointment improves this build for your upgrade focus.</div>'}
          </div>
        </details>

        <!-- CARD 4: STAT WEIGHTS & JEWEL PRIORITY -->
        <div class="build-lab-grid">
          <details class="build-card lab-section-details" data-lab-sec="weights" ${isLabOpen('weights') ? 'open' : ''}>
            <summary class="lab-section-summary">
              <div class="build-card-title" style="margin:0;">📊 Your Exact Stat Weights (PoB2 Math)</div>
              <span class="lab-section-caret">▾</span>
            </summary>
            <div class="lab-section-body">
              ${statWeights.map((w) => `
                <div class="build-lab-row">
                  <span class="small"><strong>${esc(w.label)}</strong></span>
                  <div>
                    ${w.dpsDeltaPct ? `<span class="pob-delta-pill">${fmtDelta(w.dpsDeltaPct)} DPS</span>` : ''}
                    ${w.ehpDeltaPct ? `<span class="pob-delta-pill neutral">${fmtDelta(w.ehpDeltaPct)} EHP</span>` : ''}
                  </div>
                </div>
              `).join('') || '<div class="small muted">No stat weights calculated.</div>'}
            </div>
          </details>
          <details class="build-card lab-section-details" data-lab-sec="jewels" ${isLabOpen('jewels') ? 'open' : ''}>
            <summary class="lab-section-summary">
              <div class="build-card-title" style="margin:0;">💠 Best Jewel Stats For Your Build</div>
              <span class="lab-section-caret">▾</span>
            </summary>
            <div class="lab-section-body">
              ${jewelPriority.map((w, idx) => `
                <div class="build-lab-row">
                  <span class="small"><strong>#${idx + 1} ${esc(w.label)}</strong></span>
                  <div>
                    ${w.dpsDeltaPct ? `<span class="pob-delta-pill">${fmtDelta(w.dpsDeltaPct)} DPS</span>` : ''}
                    ${w.ehpDeltaPct ? `<span class="pob-delta-pill neutral">${fmtDelta(w.ehpDeltaPct)} EHP</span>` : ''}
                  </div>
                </div>
              `).join('') || '<div class="small muted">Import build to rank Jewel modifiers.</div>'}
            </div>
          </details>
        </div>
      `;
      renderedSupportKeys = shownSupportKeys;

      el.querySelectorAll('.lab-section-details[data-lab-sec]').forEach((det) => {
        det.addEventListener('toggle', () => {
          const sec = det.dataset.labSec;
          if (sec) {
            bState.labOpenSections[sec] = det.open;
            try { localStorage.setItem('poe2_lab_open_sections', JSON.stringify(bState.labOpenSections)); } catch { /* ignore */ }
          }
        });
      });

      wireAskTriggers(el);
      wireExportCheckboxes(el);
      el.querySelectorAll('.gem-tier-filter-label, #build-lab-tier-filter, .anoint-dropdown summary .export-select-chk').forEach((node) => {
        node.addEventListener('click', (e) => e.stopPropagation());
      });
      updateMainSkillGate();
      el.querySelector('#build-lab-skill-select')?.addEventListener('change', (e) => {
        const idx = Number(e.target.value || 1);
        bState.activeLabSkillGroup = idx;
        runLocalPobLab({ forceRefreshAnoints: false, isAuto: false });
      });
      el.querySelector('#build-lab-tier-filter')?.addEventListener('change', async (e) => {
        const mt = Number(e.target.value || 0);
        bState.playstyle.maxSupportTier = mt;
        // Tier filter is a UI/AI display preference — bump adviceRev (not calcRev) so local PoB2 Lab math stays intact!
        adviceRev += 1;
        const shownBefore = renderedSupportKeys;
        renderLabView();
        // A checked support that this filter hides must not stay in the export or the Coach question.
        for (const [key, sel] of Array.from(bState.exportSelections.supports.entries())) {
          const tier = Number(sel.tier || 0);
          const aboveMaxTier = mt > 0 && !sel.lineage && tier > mt;
          if (aboveMaxTier || (shownBefore.has(key) && !renderedSupportKeys.has(key))) bState.exportSelections.supports.delete(key);
        }
        updateAllExportButtons();
        const drawer = $('build-export-drawer');
        if (drawer && !drawer.classList.contains('hidden')) openBuildPlannerExportDrawer();
        logBuildAction('lab:tier-filter', { maxSupportTier: mt });
        showToast('Support Gem Tier Filter Updated', mt > 0 ? `Showing Tier 1–${mt} supports.` : 'Showing All Support Gem Tiers (T1–T5).');
        await persistMemoryPatch({ playstyle: bState.playstyle });
      });
    }

    function formatSingleSkillDeltaText(sk) {
      const unit = sk.metricLabel === 'Avg Hit' ? 'Hit' : 'DPS';
      if (sk.fromZero) {
        return `+${fmtNum(sk.absDelta || sk.after)} ${unit}`;
      }
      return `${fmtDelta(sk.dpsDeltaPct)} ${unit}`;
    }

    /** The modifiers PoB2 could not calculate, without those a warning of the test names already. */
    function unreadModsOf(sim) {
      const warnings = (sim?.warnings || []).join();
      return (Array.isArray(sim?.unrecognizedMods) ? sim.unrecognizedMods : []).filter((mod) => !warnings.includes(mod));
    }

    function renderPobSimBadges(s, { isBundle = false } = {}) {
      if (!s?.ok) return '';
      const perSkill = Array.isArray(s.perSkill) ? s.perSkill : [];
      const ehpCls = s.ehpDeltaPct < 0 ? 'warn' : 'neutral';
      const slotHint = isBundle && Array.isArray(s.slots) && s.slots.length
        ? `<span class="pob-delta-pill muted-pill">${esc(s.slots.join(' + '))}</span>`
        : s.testedSlots?.length > 1 && s.slot
          ? `<span class="pob-delta-pill muted-pill" title="Tested in ${esc(s.testedSlots.join(' and '))}. Shown is the slot that fits your upgrade focus better.">→ ${esc(s.slot)}</span>`
          : '';
      const offhandHint = s.offhandCleared && !s.warnings?.some((w) => /is taken off/.test(w))
        ? '<span class="pob-delta-pill muted-pill" title="2-Handed weapon simulation accurately removed your Weapon 2 offhand">2H (no offhand)</span>'
        : '';
      const unreadMods = unreadModsOf(s);
      const warnPill = s.warnings?.length
        ? s.warnings.map((w) => `<span class="pob-delta-pill warn">⚠ ${esc(w)}</span>`).join('')
        : unreadMods.length ? '' : '<span class="pob-delta-pill">✅ Res &amp; Reqs OK</span>';
      const unrecPill = unreadMods.length
        ? `<span class="pob-delta-pill muted-pill" title="PoB2 did not parse ${unreadMods.length} mod line(s): ${esc(unreadMods.join(' | '))}">⚠ ${unreadMods.length} Unparsed Mod${unreadMods.length > 1 ? 's' : ''}</span>`
        : '';

      const bundleCountLabel = isBundle
        ? (s.expectedSlots && s.expectedSlots > (s.slots?.length || 0)
            ? `${s.slots?.length || 0} of ${s.expectedSlots} slots`
            : `${s.slots?.length || 0} slots`)
        : '';

      if (perSkill.length > 1) {
        const prefix = isBundle
          ? `<span class="pob-delta-pill">PoB2 Bundle (${esc(bundleCountLabel)})</span>`
          : '<span class="pob-delta-pill">PoB2 Verified</span>';
        const chipsHtml = perSkill.map((sk) => {
          const valNum = sk.fromZero ? 1 : Number(sk.dpsDeltaPct || 0);
          const cls = valNum < -0.05 ? 'neg' : Math.abs(valNum) < 0.05 ? 'flat' : '';
          const tip = `${sk.skillName || sk.shortName}: ${fmtNum(sk.before)} → ${fmtNum(sk.after)} ${sk.metricLabel || 'DPS'}`;
          return `
            <span class="pob-skill-delta-chip ${cls}" title="${esc(tip)}">
              <span class="sk-name">${esc(sk.shortName || sk.skillName)}</span>
              <span class="sk-val">${esc(formatSingleSkillDeltaText(sk))}</span>
            </span>
          `;
        }).join('');
        return `
          <div class="pob-sim-wrap">
            <div class="pob-sim-summary-row">
              ${prefix}
              ${slotHint}
              ${offhandHint}
              <span class="pob-delta-pill ${ehpCls}">${fmtDelta(s.ehpDeltaPct)} EHP</span>
              ${warnPill}
              ${unrecPill}
            </div>
            <div class="pob-multiskill-grid">${chipsHtml}</div>
          </div>
        `;
      }

      const metricShort = s.dpsMetricLabel === 'Avg Hit' ? 'Hit' : 'DPS';
      const singleSkillName = perSkill[0]?.shortName ? `${perSkill[0].shortName} ` : '';
      const dpsText = s.fromZero
        ? `+${fmtNum(perSkill[0]?.after || 0)} ${metricShort}`
        : `${fmtDelta(s.dpsDeltaPct)} ${metricShort}`;
      const dpsCls = !s.fromZero && Number(s.dpsDeltaPct || 0) < 0 ? 'warn' : '';
      const prefix = isBundle
        ? `PoB2 Combined Bundle (${bundleCountLabel}): ${singleSkillName}${dpsText}`
        : `PoB2: ${singleSkillName}${dpsText}`;
      return `
        <div class="pob-sim-wrap">
          <div class="pob-sim-summary-row">
            <span class="pob-delta-pill ${dpsCls}">${esc(prefix)}</span>
            ${slotHint}
            ${offhandHint}
            <span class="pob-delta-pill ${ehpCls}">${fmtDelta(s.ehpDeltaPct)} EHP</span>
            ${warnPill}
            ${unrecPill}
          </div>
        </div>
      `;
    }

    function formatSimDetailForCoach(s) {
      if (!s?.ok) return '';
      const perSkill = Array.isArray(s.perSkill) ? s.perSkill : [];
      const dpsPart = perSkill.length >= 1
        ? perSkill.map((sk) => `${sk.shortName || sk.skillName}: ${formatSingleSkillDeltaText(sk)}`).join(', ')
        : `${fmtDelta(s.dpsDeltaPct)} ${s.dpsMetricLabel || 'DPS'}`;
      const manaPart = s.manaDelta && (s.manaDelta.costAfter !== s.manaDelta.costBefore || s.manaDelta.regenAfter !== s.manaDelta.regenBefore)
        ? ` | Mana Cost ${s.manaDelta.costBefore}→${s.manaDelta.costAfter}, Mana Regen ${s.manaDelta.regenBefore}→${s.manaDelta.regenAfter}/s`
        : '';
      const unreadMods = unreadModsOf(s);
      const unrecPart = unreadMods.length ? ` | Unrecognized PoB2 Mods: ${unreadMods.join('; ')}` : '';
      return `PoB2 Sim (${s.slot || 'Gear'}): ${dpsPart}, ${fmtDelta(s.ehpDeltaPct)} EHP${manaPart}${s.warnings?.length ? ` | ${s.warnings.join('; ')}` : ''}${unrecPart}`;
    }

    function renderBundleBadgeHtml() {
      const sim = bState.bundleSimB;
      return sim?.ok ? `${isCurrent(sim) ? '' : OUTDATED_PILL}${renderPobSimBadges(sim, { isBundle: true })}` : '';
    }

    function renderListingSimBadgeHtml(l) {
      if (l.pobSim?.ok) {
        return `${isCurrent(l) ? '' : OUTDATED_PILL}${renderPobSimBadges(l.pobSim, { isBundle: false })}`;
      }
      if (l.pobSimError && isCurrent(l)) {
        return `
          <div class="pob-sim-wrap">
            <div class="pob-sim-summary-row">
              <span class="pob-delta-pill muted-pill" title="${esc(l.pobSimError)}">PoB2 check unavailable</span>
            </div>
          </div>
        `;
      }
      if (bState.shopperSimActive) {
        return `
          <div class="pob-sim-wrap">
            <div class="pob-sim-summary-row">
              <span class="pob-delta-pill muted-pill">⚙️ Checking in local PoB2...</span>
            </div>
          </div>
        `;
      }
      return '';
    }

    function renderPriceFixRiskBadge(l) {
      const comparison = l?.priceFixRisk;
      if (l?.isInstantBuyout || typeof comparison?.belowInstantBuyout !== 'boolean') return '';
      const below = comparison.belowInstantBuyout;
      const label = below ? 'Below 40% of Instant Buyout - not counted' : 'Whisper listing - not counted';
      return '<span class="pricefix-pill ' + (below ? 'medium' : 'low') + '">' + esc(label) + '</span>';
    }

    function partitionItemListings(rawListings = [], tradeMode = 'both', targetCleanCount = 3) {
      const mode = String(tradeMode || 'both').toLowerCase();
      const filtered = (Array.isArray(rawListings) ? rawListings : [])
        .map((l, origIdx) => ({ l, origIdx }))
        .filter(({ l }) => {
          if (!l) return false;
          if (mode === 'instant') return Boolean(l.isInstantBuyout);
          if (mode === 'whisper') return !l.isInstantBuyout;
          return true;
        });

      const primaryEntries = [];
      const moreEntries = [];
      let cleanCount = 0;
      for (const entry of filtered) {
        const isBelowBuyout = !entry.l.isInstantBuyout && entry.l.priceFixRisk?.belowInstantBuyout === true;
        if (cleanCount < targetCleanCount) {
          primaryEntries.push({ ...entry, collapsedPriceFix: isBelowBuyout });
          if (!isBelowBuyout) cleanCount += 1;
        } else {
          moreEntries.push({ ...entry, collapsedPriceFix: isBelowBuyout });
        }
      }
      return { filtered, primaryEntries, moreEntries };
    }

    function renderLiveListingRow(l, slot = '', simDomId = '', { collapsedPriceFix = false } = {}) {
      const typeBadge = l.isInstantBuyout
        ? `<span class="pill trade-instant">⚡ Merchant Buyout${l.goldFee ? ` · ${fmtNum(l.goldFee)}g` : ''}</span>`
        : `<span class="pill trade-stash">💬 Stash Tab</span>`;
      const actionBtn = l.isInstantBuyout
        ? `<button class="btn btn-primary btn-sm build-trade-btn" data-url="${esc(l.tradeUrl)}">Open Trade Listing ↗</button>`
        : l.whisper
          ? `<button class="btn btn-primary btn-sm build-whisper-btn" data-whisper="${esc(l.whisper)}">📋 Copy Whisper</button>`
          : `<button class="btn btn-secondary btn-sm build-trade-btn" data-url="${esc(l.tradeUrl)}">Open Trade Listing ↗</button>`;
      const priceFixBadge = renderPriceFixRiskBadge(l);
      const purchaseOptionLine = l.isInstantBuyout
        ? `<span class="trade-purchase-meta instant">⚡ Travel to Hideout (Instant Buyout${l.goldFee ? ` · ${fmtNum(l.goldFee)}g` : ''})</span>`
        : `<span class="trade-purchase-meta whisper">💬 Direct Whisper Only (In-Person Trade)</span>${priceFixBadge}`;
      const copyNameBtn = String(l.rarity || '').toLowerCase() === 'unique' && l.itemName
        ? `<button class="btn btn-secondary btn-sm build-copy-name-btn" data-name="${esc(l.itemName)}" title="Copy Unique name to paste into PoE 2's in-game / Market">📋 Copy Name</button>`
        : '';
      const browserHint = (l.isInstantBuyout || !l.whisper)
        ? `<span class="trade-browser-hint">Browser: ${esc(bState.tradeBrowserLabel)}</span>`
        : '';
      const modsLine = (l.explicitMods || []).slice(0, 4).join(' · ');
      const simBadge = renderListingSimBadgeHtml(l);

      const innerHtml = `
        <div class="build-live-listing">
          <div class="build-live-top">
            <div>
              <strong class="gold-text">${esc(l.priceText)}</strong>
              <span class="small">${esc(l.itemName)}</span>
              ${l.ilvl ? `<span class="muted small">ilvl ${esc(l.ilvl)}</span>` : ''}
              ${typeBadge}
              ${l.statlessFallback
                ? `<span class="pill" style="background:rgba(217,119,6,0.22);color:#fbbf24;" title="Requested target mods could not be filtered on Trade${Array.isArray(l.unresolvedTargetMods) && l.unresolvedTargetMods.length ? ': ' + esc(l.unresolvedTargetMods.join('; ')) : ''} — category/price search only; verify rolls before buying">⚠ Unfiltered (check rolls)</span>`
                : Array.isArray(l.unresolvedTargetMods) && l.unresolvedTargetMods.length
                  ? `<span class="pill" style="background:rgba(217,119,6,0.22);color:#fbbf24;" title="Could not filter target mod(s): ${esc(l.unresolvedTargetMods.join('; '))}">⚠ Partial filter (check rolls)</span>`
                  : l.relaxed
                    ? '<span class="pill" title="Exact mod combo had 0 listings; broadened to match fewer mods — verify rolls before buying">⚠ Broadened match</span>'
                    : ''}
              <span class="muted small">${esc(l.age || '')}</span>
            </div>
            <div class="form-actions" style="align-items:flex-start;">
              <div class="trade-action-stack">
                <div class="trade-action-row">${actionBtn}${copyNameBtn}${browserHint}</div>
                <div class="trade-purchase-line">${purchaseOptionLine}</div>
              </div>
              <button class="btn btn-secondary btn-sm build-ask-trigger" data-sim-ask-id="${esc(simDomId)}" data-chip-type="Trade Listing" data-slot="${esc(slot)}" data-tag="${esc(`${l.itemName} (${l.priceText})`)}" data-detail="${esc(isCurrent(l) && l.pobSim?.ok ? formatSimDetailForCoach(l.pobSim) : modsLine)}" ${isCurrent(l) && l.pobSim?.ok ? `data-calc-rev="${l.calcRev}" ` : ''}data-item-text="${esc(l.rawItemText || '')}">💬 Ask Build Coach</button>
            </div>
          </div>
          <div class="listing-sim-slot" data-sim-badge-id="${esc(simDomId)}">${simBadge}</div>
          ${modsLine ? `<div class="muted small build-live-mods">${esc(modsLine)}</div>` : ''}
        </div>
      `;

      if (collapsedPriceFix && l.priceFixRisk?.belowInstantBuyout === true) {
        return `
          <details class="listing-pricefix-collapsed">
            <summary>
              <span class="pricefix-pill medium">Below 40% of Instant Buyout - not counted</span>
              <strong class="gold-text small">${esc(l.priceText)}</strong>
              <span class="small muted">${esc(l.itemName)} · ${esc(l.seller || 'Seller')} · ${esc(l.age || '')}</span>
              <span class="boss-atk-caret">▾</span>
            </summary>
            <div class="listing-pricefix-body">${innerHtml}</div>
          </details>
        `;
      }
      return innerHtml;
    }

    function renderShoppingItemCard(g, optKey = 'A', itemIdx = 0, { defaultOpen = true } = {}) {
      const activeMode = bState.playstyle.tradeMode || 'both';
      const { filtered, primaryEntries, moreEntries } = partitionItemListings(g.liveListings || [], activeMode, shopperPrimaryBatchSize());
      const live = filtered.map((e) => e.l);
      const instantCount = live.filter((l) => Boolean(l?.isInstantBuyout)).length;
      const whisperCount = live.length - instantCount;
      const collapsedFixCount = primaryEntries.filter((e) => e.collapsedPriceFix).length;
      const cardPurchaseMeta = live.length > 0
        ? (instantCount > 0 && whisperCount === 0
          ? `<span class="trade-purchase-meta instant">⚡ Travel to Hideout available (${instantCount}/${live.length} instant buyout)</span>`
          : instantCount > 0 && whisperCount > 0
            ? `<span class="trade-purchase-meta mixed">⚡ Travel to Hideout (${instantCount}) · 💬 Direct Whisper Only (${whisperCount})</span>`
            : `<span class="trade-purchase-meta whisper">💬 Direct Whisper Only (no instant hideout buyout found)</span>`)
        : `<span class="trade-purchase-meta muted">${activeMode === 'instant' ? 'No Instant Buyout listings matched — try "Both" or click Open Trade Listing ↗' : activeMode === 'whisper' ? 'No Whisper-Only listings matched — try "Both" or click Open Trade Listing ↗' : 'Purchase options: Instant Buyout &amp; Direct Whisper on PoE 2 Trade'}</span>`;
      const itemKey = `${optKey}:${itemIdx}`;
      const checked = bState.exportSelections.items.has(itemKey) ? 'checked' : '';
      // The AI may write a modifier as an object with its number beside it.
      const targetStats = (Array.isArray(g.targetStats) ? g.targetStats : []).map((stat) => {
        if (!stat?.template) return stat;
        return !stat.min ? stat.template : /^[^#]*#[^#]*$/.test(stat.template) ? stat.template.replace('#', stat.min) : `${stat.template} (at least ${stat.min})`;
      }).filter((stat) => typeof stat === 'string');
      const itemNote = [
        targetStats.length ? `Target Mods: ${targetStats.join(', ')}` : '',
        g.estimatedCost ? `Est. Cost: ${g.estimatedCost}` : '',
        g.why || '',
      ].filter(Boolean).join('\n');

      const hasOnlyOtherPurchaseTypes = !live.length && g.liveListings?.length > 0;
      const tradeNotes = [
        g.tradeSearchNote,
        hasOnlyOtherPurchaseTypes || (!live.length && !g.tradeSearchNote)
          ? 'No listings matched the selected Trade Purchase Type filter in this batch — click Shop & Generate Plan to re-query Trade, or check Next Listings below.'
          : '',
      ].filter(Boolean);
      const tradeNotesHtml = tradeNotes.map((note) => `<div class="build-trade-note-row">ℹ️ ${esc(note)}</div>`).join('');

      const extraIdsCount = Array.isArray(g.extraListingIds) ? g.extraListingIds.length : 0;
      const moreCount = moreEntries.length;
      const isLoadingMore = Boolean(g._loadingMore);
      const moreSectionHtml = (moreCount > 0 || extraIdsCount > 0) ? `
        <details class="more-listings-details" data-more-opt="${esc(optKey)}" data-more-item="${itemIdx}"${g._moreListingsOpen ? ' open' : ''}>
          <summary>▾ Next Listings in Line (${moreCount > 0 ? `${moreCount} ready` : ''}${moreCount > 0 && extraIdsCount > 0 ? ' · ' : ''}${extraIdsCount > 0 ? `+${extraIdsCount} more on Trade` : ''})</summary>
          <div class="more-listings-body">
            ${moreEntries.map((ent) => renderLiveListingRow(ent.l, g.slot || '', `${optKey}_${itemIdx}_${ent.origIdx}`, { collapsedPriceFix: ent.collapsedPriceFix })).join('')}
            ${extraIdsCount > 0 && g.liveQueryId ? `
              <div style="margin-top:6px;">
                <button type="button" class="btn btn-secondary btn-sm build-load-more-listings-btn" data-opt-key="${esc(optKey)}" data-item-idx="${itemIdx}"${isLoadingMore ? ' disabled' : ''}>${isLoadingMore ? '⏳ Loading next listings from PoE 2 Trade...' : `⬇ Load Next ${Math.min(shopperMoreBatchSize(), extraIdsCount)} Live Listings from PoE 2 Trade`}</button>
              </div>
            ` : ''}
          </div>
        </details>
      ` : '';

      const summaryCountBadge = live.length
        ? `<span class="pill" style="font-size:10px;">${g.liveTotalMatches ? `${fmtNum(g.liveTotalMatches)} live` : `${live.length} shown`}</span>`
        : '';
      const itemOpen = g._expanded !== undefined ? Boolean(g._expanded) : Boolean(defaultOpen);

      return `
        <details class="build-upgrade-card build-item-details" data-item-opt="${esc(optKey)}" data-item-idx="${itemIdx}"${itemOpen ? ' open' : ''}>
          <summary class="build-upgrade-head build-item-summary">
            <div class="build-item-summary-left">
              <input type="checkbox" class="export-select-chk" data-exp-kind="items" data-exp-key="${esc(itemKey)}" data-exp-slot="${esc(g.slot || 'Weapon 1')}" data-exp-name="${esc(g.title || 'Upgrade')}" data-exp-note="${esc(itemNote)}" ${checked} title="Select to include in Build Planner export or Ask Build Coach" />
              <span class="pill">${esc(g.slot || 'Gear')}</span>
              <span class="pill">${esc(g.kind || 'Upgrade')}</span>
              <strong>${esc(g.title)}</strong>
              ${summaryCountBadge}
            </div>
            <div class="build-item-summary-right">
              <span class="gold-text small">${esc(g.estimatedCost || '')}</span>
              <span class="shopper-caret">▾</span>
            </div>
          </summary>
          <div class="build-item-body">
            ${targetStats.length ? `<div class="small" style="margin:4px 0;"><strong>Target Mods:</strong> ${targetStats.map(esc).join(' · ')}</div>` : ''}
            <div class="small muted">${esc(g.why || '')}</div>
            ${tradeNotesHtml}
            ${primaryEntries.length ? `
              <div class="build-live-list">
                <div class="small gold-text" style="margin-top:5px;">
                  <strong>Live For Sale Right Now (${g.liveTotalMatches ? `${fmtNum(g.liveTotalMatches)} matches` : `${live.length} shown`}):</strong>
                  ${collapsedFixCount ? `<span class="muted small" style="margin-left:6px;">(${collapsedFixCount} high-risk price-fix listing${collapsedFixCount > 1 ? 's' : ''} auto-collapsed &amp; extra clean option${collapsedFixCount > 1 ? 's' : ''} promoted)</span>` : ''}
                </div>
                ${primaryEntries.map((ent) => renderLiveListingRow(ent.l, g.slot || '', `${optKey}_${itemIdx}_${ent.origIdx}`, { collapsedPriceFix: ent.collapsedPriceFix })).join('')}
                ${moreSectionHtml}
              </div>
            ` : moreSectionHtml}
            <div class="form-actions" style="margin-top:6px;align-items:flex-start;">
              ${g.tradeUrl ? `<div class="trade-action-stack"><div class="trade-action-row"><button class="btn btn-secondary btn-sm build-trade-btn" data-url="${esc(g.tradeUrl)}">Open Trade Listing ↗</button><span class="trade-browser-hint">Browser: ${esc(bState.tradeBrowserLabel)}</span></div><div class="trade-purchase-line">${cardPurchaseMeta}</div></div>` : ''}
              ${g.uniqueName ? `<button class="btn btn-secondary btn-sm build-copy-name-btn" data-name="${esc(g.uniqueName)}">📋 Copy Name</button>` : ''}
              <button class="btn btn-secondary btn-sm build-ask-trigger" data-chip-type="Upgrade" data-slot="${esc(g.slot || '')}" data-tag="${esc(`${g.slot}: ${g.title}`)}" data-detail="${esc(`${g.estimatedCost || ''} — ${g.why || ''}`)}">💬 Ask Build Coach</button>
            </div>
          </div>
        </details>
      `;
    }

    function renderInstantAnalysisAndPlan() {
      const mainCol = $('build-recs-main');
      const checksCol = $('build-checks-col');
      const sideCol = $('build-buffs-side');
      if (!mainCol || !sideCol) return;

      const a = bState.analysis;
      const p = bState.aiPlan;
      const exportHelpText = 'Check the boxes next to any gear upgrades you want, then click Export to Build to save them as shopping targets in a PoE 2 .build file.';

      // ================================================================
      // SUBTAB 2: UPGRADE SHOPPER (PURE, UNCLUTTERED SHOPPING PLAN ONLY!)
      // ================================================================
      const shopperSections = [];
      shopperSections.push(`<div id="shopper-generating-banner" class="shopper-generating-banner ${bState.loadingPlan ? '' : 'hidden'}"></div>`);
      if (bState.planQueueWarning) shopperSections.push(`<div class="shopper-notice-bar">⚠ ${esc(bState.planQueueWarning)}</div>`);
      if (p) {
        if (bState.planOutdatedCharNotice) {
          shopperSections.push(`
            <div class="shopper-warn-bar shopper-outdated-banner" style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
              <span>⚠ ${esc(bState.planOutdatedCharNotice)}</span>
              <button type="button" id="build-shopper-refresh-outdated-btn" class="btn btn-primary btn-sm">↻ Re-Shop Now</button>
            </div>
          `);
        }
        const hasRec = Boolean(p.recommendedOption && !p.noEligibleRecommendation);
        const recKey = hasRec ? p.recommendedOption : '';
        const recMeta = hasRec ? OPTION_META[recKey] : { icon: '⚠', label: 'No Eligible Recommendation' };
        const focusLabel = bState.playstyle.sliderMode !== 'manual' ? 'Auto' : (FOCUS_LABELS[bState.playstyle.focusTick] || 'Balanced');
        const planBudgetLabel = p._budget || p.budget || getEffectiveBudget();
        const planLeagueLabel = p._league || p.league || getCurrentLeague();
        const budgetMismatch = Boolean(bState.budgetChangedNotice || (p._budget && p._budget !== getEffectiveBudget()));
        const leagueMismatch = Boolean(bState.leagueChangedNotice || (p._league && p._league !== getCurrentLeague()));
        const planChangeNotice = bState.planSkillMismatchNotice || (isCurrent(p) || bState.shopperPlanStale ? '' : 'Your skills, level or settings changed after this plan was made. Click Shop & Generate Plan again if you want AI picks that fit.');
        shopperSections.push(`
          <div class="build-summary-banner">
            <div class="build-section-head">
              <div><strong>${hasRec ? `★ AI Recommended Pick: ${recMeta.icon} ${esc(recMeta.label)}` : `${recMeta.icon} ${esc(recMeta.label)}`}</strong> <span class="pill">${esc(focusLabel)} · ${esc(planBudgetLabel)}</span></div>
              <span class="help-btn-pair">
                <button class="btn btn-secondary btn-sm build-coach-selected-btn">💬 Ask Build Coach</button>
                <button class="btn btn-secondary btn-sm build-export-open-btn">📌 Export to Build</button>
                <button type="button" class="help-circle" data-help="${esc(exportHelpText)}">?</button>
              </span>
            </div>
            ${p.recommendedReason ? `<div style="margin-top:3px;">${esc(p.recommendedReason)}</div>` : ''}
            ${p.summary ? `<div class="small muted" style="margin-top:3px;">${esc(p.summary)}</div>` : ''}
            ${budgetMismatch ? `<div class="shopper-warn-bar" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;"><span>⚠ Budget changed to <strong>${esc(getEffectiveBudget())}</strong> — recommendations below were shopped for <strong>${esc(planBudgetLabel)}</strong>. Click <strong>Re-Shop Now</strong> to refresh within your new budget.</span><button type="button" id="build-shopper-reshop-budget-btn" class="btn btn-primary btn-sm">↻ Re-Shop Now</button></div>` : ''}
            ${leagueMismatch ? `<div class="shopper-warn-bar" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;"><span>⚠ Active league changed to <strong>${esc(getCurrentLeague())}</strong> — results below were shopped for <strong>${esc(planLeagueLabel)}</strong>. Click <strong>Re-Shop Now</strong> for live listings in your current league.</span><button type="button" id="build-shopper-reshop-league-btn" class="btn btn-primary btn-sm">↻ Re-Shop Now</button></div>` : ''}
            ${bState.targetChangedNotice ? '<div class="shopper-warn-bar" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;"><span>⚠ You changed your target guide after this plan was requested, so the picks below do not follow it. Click <strong>Re-Shop Now</strong> for a plan that does.</span><button type="button" id="build-shopper-reshop-target-btn" class="btn btn-primary btn-sm">↻ Re-Shop Now</button></div>' : ''}
            ${bState.tradeModeChangedNotice ? `<div class="shopper-notice-bar" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;"><span>ℹ Trade Purchase Type filter changed — results below are filtered locally from your previous search. Click <strong>Re-Shop Now</strong> to query PoE 2 Trade directly with this filter.</span><button type="button" id="build-shopper-reshop-mode-btn" class="btn btn-secondary btn-sm">↻ Re-Shop Now</button></div>` : ''}
            ${planChangeNotice ? `<div class="shopper-notice-bar">ℹ ${esc(planChangeNotice)}</div>` : ''}
            ${p.ciFilterNotice ? `<div class="shopper-notice-bar">🛡 ${esc(p.ciFilterNotice)}</div>` : ''}
            ${p.parseWarning ? `<div class="shopper-warn-bar" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;"><span>⚠ ${esc(p.parseWarning)}</span><button type="button" id="build-shopper-retry-btn" class="btn btn-secondary btn-sm">↻ Retry Plan</button></div>` : ''}
            <div id="shopper-sim-progress-bar" class="shopper-sim-progress ${bState.shopperSimActive && bState.shopperSimProgress ? '' : 'hidden'}">${bState.shopperSimActive && bState.shopperSimProgress ? `⚙️ Testing live Trade listings in your local Path of Building 2 (${bState.shopperSimProgress.done}/${bState.shopperSimProgress.total}) — DPS &amp; EHP badges appear automatically as each finishes...` : ''}</div>
            ${bState.aiModelLabel ? `<div class="muted small" style="margin-top:3px;">Powered by ${esc(bState.aiModelLabel)}</div>` : ''}
          </div>
        `);

        shopperSections.push(renderGroundingHtml({ sources: bState.aiSources, searchEntryPoint: bState.aiSearchEntryPoint }));
        const opts = p.shoppingOptions && typeof p.shoppingOptions === 'object' ? p.shoppingOptions : {};
        // Always keep Options in fixed A -> B -> C -> D order; highlight Recommended open & prominent, non-recommended compact & muted!
        const orderedKeys = ['A', 'B', 'C', 'D'];
        for (const k of orderedKeys) {
          const opt = opts[k];
          if (!opt || typeof opt !== 'object') continue;
          const rawItems = Array.isArray(opt.items) ? opt.items : [];
          const optEntries = rawItems.map((it, rawIdx) => ({ it, rawIdx })).filter(({ it }) => it && typeof it === 'object');
          const meta = OPTION_META[k] || { icon: '◆', label: `Option ${k}` };
          const isRec = k === recKey;
          const optOpen = opt._expanded !== undefined ? Boolean(opt._expanded) : isRec;
          const bundleBadge = k === 'B'
            ? `<div id="shopper-bundle-sim-slot" style="margin:4px 0;">${renderBundleBadgeHtml()}</div>`
            : '';
          const itemCountLabel = optEntries.length > 1 ? `<span class="pill" style="font-size:10px;margin-left:5px;">${optEntries.length} slots</span>` : '';
          shopperSections.push(`
            <details class="build-card build-option-details ${isRec ? 'build-option-recommended' : 'build-option-secondary'}" data-opt-key="${esc(k)}"${optOpen ? ' open' : ''}>
              <summary class="build-upgrade-head build-option-summary">
                <div class="build-card-title">
                  ${meta.icon} ${esc(meta.label)}${opt.title ? ` — ${esc(opt.title)}` : ''}
                  ${isRec ? '<span class="badge badge-gold" style="margin-left:6px;">★ Recommended</span>' : ''}
                  ${itemCountLabel}
                </div>
                <div class="build-item-summary-right">
                  <span class="gold-text small">${esc(opt.totalEstimatedCost || '')}</span>
                  <span class="shopper-caret">▾</span>
                </div>
              </summary>
              <div class="build-option-body">
                ${bundleBadge}
                ${opt.extraNeeded ? `<div class="small" style="color:#fcd34d;"><strong>⏳ Save-Up Target:</strong> ${esc(opt.extraNeeded)}</div>` : ''}
                ${opt.why ? `<div class="small muted">${esc(opt.why)}</div>` : ''}
                ${opt.removedItems?.length ? `<div class="small muted">Left out of this option because of your budget or the item limit: ${esc(opt.removedItems.join(', '))}</div>` : ''}
                ${optEntries.map(({ it, rawIdx }) => renderShoppingItemCard(it, k, rawIdx, { defaultOpen: optEntries.length === 1 })).join('')}
              </div>
            </details>
          `);
        }

        if (Array.isArray(p.easyCrafts) && p.easyCrafts.length) {
          shopperSections.push(`
            <div class="build-card">
              <div class="build-card-title">⚒️ Easy Crafts on Your Current Gear</div>
              ${p.easyCrafts.map((c) => `
                <div class="build-item-row">
                  <div>
                    <strong>${esc(c.slot)}:</strong> ${esc(c.action)}
                    <div class="small muted">${esc(c.why || '')}</div>
                  </div>
                  <button class="btn btn-secondary btn-sm build-ask-trigger" data-chip-type="Craft" data-tag="${esc(`Craft on ${c.slot}: ${c.action}`)}" data-detail="${esc(c.why || '')}">💬 Ask Build Coach</button>
                </div>
              `).join('')}
            </div>
          `);
        }

        if (Array.isArray(p.skillAndSupportUpgrades) && p.skillAndSupportUpgrades.length) {
          shopperSections.push(`
            <div class="build-card">
              <div class="build-card-title">💎 Skill &amp; Support Gem Upgrades</div>
              ${p.skillAndSupportUpgrades.map((sk) => `
                <div class="build-item-row">
                  <div>
                    <strong>${esc(sk.skill)}:</strong> ${esc(sk.change)}
                    <div class="small muted">${esc(sk.why || '')}</div>
                  </div>
                  <button class="btn btn-secondary btn-sm build-ask-trigger" data-chip-type="Gem" data-tag="${esc(`${sk.skill}: ${sk.change}`)}" data-detail="${esc(sk.why || '')}">💬 Ask Build Coach</button>
                </div>
              `).join('')}
            </div>
          `);
        }
        const { nextNodes, bestAnoint, why: treeWhy } = p.passiveAndAnoint || {};
        const nodeNames = [nextNodes].flat().filter(Boolean).join(', ');
        if (nodeNames || bestAnoint) {
          shopperSections.push(`
            <div class="build-card">
              <div class="build-card-title">🌳 Passives &amp; Anoint</div>
              ${nodeNames ? `<div class="small"><strong>Next passives:</strong> ${esc(nodeNames)}</div>` : ''}
              ${bestAnoint ? `<div class="small"><strong>Best anoint:</strong> ${esc(bestAnoint)}</div>` : ''}
              ${treeWhy ? `<div class="small muted">${esc(treeWhy)}</div>` : ''}
            </div>
          `);
        }
      } else {
        shopperSections.push(`
          <div class="build-card" style="text-align:center;padding:24px 18px;">
            <strong class="gold-text" style="font-size:14px;">🛒 Live PoE 2 Trade Upgrade Shopper</strong>
            <div class="small muted" style="max-width:600px;margin:8px auto 14px;line-height:1.5;">
              Pick your <strong>Budget</strong> &amp; <strong>Upgrade Focus</strong> on the left, then generate a live shopping plan comparing:
              <br/><strong>Option A</strong> (1 Big Item) · <strong>Option B</strong> (Multi-Item Bundle) · <strong>Option C</strong> (Worth Saving Up For) · <strong>Option D</strong> (Off-Guide Value Pick)
              <br/>${slimModeEnabled() ? 'Slim Mode: local PoB2 automatically checks a smaller selection of listings.' : 'Every live listing is automatically checked with your local Path of Building 2 math!'}
            </div>
            <button id="build-shopper-launch-btn" class="btn btn-primary">✨ Shop &amp; Generate Plan (${esc(getEffectiveBudget())})</button>
          </div>
        `);
      }
      mainCol.innerHTML = shopperSections.join('');
      mainCol.querySelector('#build-shopper-launch-btn')?.addEventListener('click', handleGeneratePlan);
      mainCol.querySelector('#build-shopper-retry-btn')?.addEventListener('click', handleGeneratePlan);
      mainCol.querySelector('#build-shopper-refresh-outdated-btn')?.addEventListener('click', handleGeneratePlan);
      mainCol.querySelector('#build-shopper-reshop-mode-btn')?.addEventListener('click', handleGeneratePlan);
      mainCol.querySelector('#build-shopper-reshop-budget-btn')?.addEventListener('click', handleGeneratePlan);
      mainCol.querySelector('#build-shopper-reshop-league-btn')?.addEventListener('click', handleGeneratePlan);
      mainCol.querySelector('#build-shopper-reshop-target-btn')?.addEventListener('click', handleGeneratePlan);
      mainCol.querySelectorAll('.build-item-summary .export-select-chk').forEach((chk) => {
        chk.addEventListener('click', (e) => e.stopPropagation());
      });

      // Persist open/closed state of Option, Item & Next-Listings dropdowns across re-renders!
      mainCol.querySelectorAll('details.build-option-details[data-opt-key]').forEach((det) => {
        det.addEventListener('toggle', () => {
          const optObj = bState.aiPlan?.shoppingOptions?.[det.dataset.optKey];
          if (optObj) optObj._expanded = det.open;
        });
      });
      mainCol.querySelectorAll('details.build-item-details[data-item-opt]').forEach((det) => {
        det.addEventListener('toggle', () => {
          const itemObj = bState.aiPlan?.shoppingOptions?.[det.dataset.itemOpt]?.items?.[Number(det.dataset.itemIdx)];
          if (itemObj) itemObj._expanded = det.open;
        });
      });
      mainCol.querySelectorAll('details.more-listings-details[data-more-opt]').forEach((det) => {
        det.addEventListener('toggle', () => {
          const itemObj = bState.aiPlan?.shoppingOptions?.[det.dataset.moreOpt]?.items?.[Number(det.dataset.moreItem)];
          // A list that is drawn open reports that as well.
          if (!itemObj || det.open === Boolean(itemObj._moreListingsOpen)) return;
          itemObj._moreListingsOpen = det.open;
          if (det.open) simulateExtraListingsInLocalPob(det.dataset.moreOpt, Number(det.dataset.moreItem), itemObj).catch(() => {});
        });
      });

      mainCol.querySelectorAll('.build-load-more-listings-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const optKey = btn.dataset.optKey || '';
          const itemIdx = Number(btn.dataset.itemIdx || 0);
          const itemObj = bState.aiPlan?.shoppingOptions?.[optKey]?.items?.[itemIdx];
          if (!itemObj || itemObj._loadingMore || !itemObj.liveQueryId || !Array.isArray(itemObj.extraListingIds) || !itemObj.extraListingIds.length) return;
          const isStillShown = () => bState.aiPlan?.shoppingOptions?.[optKey]?.items?.[itemIdx] === itemObj;
          const batchIds = itemObj.extraListingIds.slice(0, shopperMoreBatchSize());
          itemObj._loadingMore = true;
          btn.disabled = true;
          btn.textContent = '⏳ Loading next listings from PoE 2 Trade...';
          try {
            const resp = await fetchForLoadedBuild('/api/trade/fetch-more', {
              method: 'POST',
              body: JSON.stringify({
                queryId: itemObj.liveQueryId,
                ids: batchIds,
                continuationToken: itemObj.continuationToken || '',
                // The query belongs to the league this plan was shopped in, even if the setting changed since.
                league: bState.aiPlan._league || getCurrentLeague(),
                tradeMode: bState.playstyle.tradeMode || 'both',
              }),
            });
            if (!isStillShown()) return;
            const fetched = Array.isArray(resp?.listings) ? resp.listings : [];
            const existingKeys = new Set(
              (itemObj.liveListings || []).map((l) => l?.id || `${l?.seller || ''}|${l?.priceText || ''}|${l?.itemName || ''}`)
            );
            const dedupedNew = fetched.filter((l) => {
              const k = l?.id || `${l?.seller || ''}|${l?.priceText || ''}|${l?.itemName || ''}`;
              if (existingKeys.has(k)) return false;
              existingKeys.add(k);
              return true;
            });
            itemObj.liveListings = [...(itemObj.liveListings || []), ...dedupedNew];
            itemObj.extraListingIds = itemObj.extraListingIds.slice(batchIds.length);
            const baseWarning = itemObj.baseTypeWarning || itemObj.tradeSearchNote?.match(/The search does not ask for the base type .+$/)?.[0];
            if (resp.omittedAnointments?.length) itemObj.omittedAnointments = resp.omittedAnointments;
            if (itemObj.omittedAnointments?.length) {
              if (resp.queryId) Object.assign(itemObj, { liveQueryId: resp.queryId, tradeUrl: resp.tradeUrl, liveTotalMatches: resp.total,
                extraListingIds: resp.extraListingIds, continuationToken: resp.continuationToken, relaxedSearch: true });
              itemObj.tradeSearchStatus = itemObj.liveListings.length ? 'ok' : 'zero_matches';
              itemObj.tradeSearchNote = (itemObj.liveListings.length ? 'Showing listings' : 'No listings found even')
                + ' without requiring the requested anointment (' + itemObj.omittedAnointments.join(', ') + '). Check the cost of adding it yourself.';
            } else if (itemObj.relaxedSearch && itemObj.liveListings.length && itemObj.tradeSearchStatus === 'zero_matches') {
              itemObj.tradeSearchStatus = 'ok';
              itemObj.tradeSearchNote = itemObj.tradeSearchNote?.replace('No listings found even without requiring', 'Showing listings without requiring');
            } else if (itemObj.tradeSearchStatus === 'partial' || (itemObj.tradeSearchStatus === 'zero_matches' && !itemObj.relaxedSearch)) {
              itemObj.tradeSearchStatus = itemObj.liveListings.length ? 'ok' : 'zero_matches';
              itemObj.tradeSearchNote = itemObj.liveListings.length ? '' : 'No exact listings matched in this batch. '
                + (itemObj.extraListingIds.length ? 'Check Next Listings for more matches.' : 'Open Trade to check the filters.');
            }
            if (baseWarning && !itemObj.tradeSearchNote?.includes(baseWarning)) {
              itemObj.tradeSearchNote = [itemObj.tradeSearchNote, baseWarning].filter(Boolean).join(' ');
            }
            itemObj._moreListingsOpen = true;
            itemObj._expanded = true;
            if (bState.aiPlan?.shoppingOptions?.[optKey]) bState.aiPlan.shoppingOptions[optKey]._expanded = true;
            itemObj._loadingMore = false;
            renderInstantAnalysisAndPlan();
            simulateExtraListingsInLocalPob(optKey, itemIdx, itemObj).catch(() => {});
          } catch (err) {
            itemObj._loadingMore = false;
            if (!isStillShown()) return;
            renderInstantAnalysisAndPlan();
            if (err?.name !== 'AbortError') showToast('Could Not Load More', err?.message || 'PoE 2 Trade temporarily unavailable.');
          } finally {
            itemObj._loadingMore = false;
          }
        });
      });
      syncShopperGeneratingUi();

      // ================================================================
      // SUBTAB 3: DEDICATED BUFFS, EXPEDITION RUNES, TATTOOS & CHECKS
      // ================================================================
      if (checksCol) {
        const checkSections = [];
        if (a?.bottlenecks?.length) {
          checkSections.push(`
            <div class="build-card">
              <div class="build-card-title">⚡ Instant Build Check (Path of Building Math)</div>
              ${a.bottlenecks.map((bn) => `
                <div class="build-item-row ${bn.severity === 'high' ? 'sev-high' : ''}">
                  <div>
                    <strong>${esc(bn.title)}</strong>
                    <div class="small muted">${esc(bn.detail)}</div>
                  </div>
                  <button class="btn btn-secondary btn-sm build-ask-trigger" data-chip-type="Bottleneck" data-tag="${esc(bn.title)}" data-detail="${esc(bn.detail)}">💬 Ask Build Coach</button>
                </div>
              `).join('')}
            </div>
          `);
        } else {
          checkSections.push(`
            <div class="build-card">
              <div class="build-card-title">⚡ Instant Build Check</div>
              <div class="small muted">✅ No critical resistance or defense gaps flagged for your current level!</div>
            </div>
          `);
        }

        if (a?.easyCrafts?.length) {
          checkSections.push(`
            <div class="build-card">
              <div class="build-card-title">⚒️ Instant Easy Craft &amp; Socket Checks</div>
              ${a.easyCrafts.map((c) => `
                <div class="build-item-row">
                  <div><strong>${esc(c.slot)}</strong> (${esc(c.itemName)}): ${esc(c.suggestions.join(' · '))}</div>
                  <button class="btn btn-secondary btn-sm build-ask-trigger" data-chip-type="Craft" data-tag="${esc(`Easy craft on ${c.slot}`)}">💬 Ask Build Coach</button>
                </div>
              `).join('')}
            </div>
          `);
        }

        const buildRunes = Array.isArray(a?.recommendedExpeditionRunes)
          ? a.recommendedExpeditionRunes
          : (a?.expeditionRunes || []);
        const weaponLabel = a?.equippedWeaponSummary || 'Your Build';
        if (buildRunes.length) {
          checkSections.push(`
            <div class="build-card">
              <div class="build-section-head">
                <div class="build-card-title">🔥 Recommended Runes &amp; Soul Cores (${esc(weaponLabel)})</div>
                <button type="button" class="btn btn-secondary btn-sm build-open-guide-btn" data-guide-jump="runes">📖 Full Catalog in PoE2 Guide ↗</button>
              </div>
              <div class="small muted">Filtered strictly to your equipped weapon &amp; damage setup — top recommendations sorted to the top.</div>
              ${buildRunes.map((er) => `
                <div class="build-expedition-rune">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                      ${er.recommended ? '<span class="rune-top-pick-badge">⭐ Top Pick</span>' : ''}
                      <strong class="small gold-text">${esc(er.name)}</strong>
                    </div>
                    <span class="pill">${esc(er.slot)}</span>
                  </div>
                  <div class="small" style="margin-top:2px;">${esc(er.effect)}</div>
                  <div class="muted" style="font-size:10.5px;margin-top:2px;">${er.matchReason ? `<span style="color:#a7f3d0;">${esc(er.matchReason)}</span> · ` : ''}${esc(er.source)}</div>
                </div>
              `).join('')}
            </div>
          `);
        }

        checksCol.innerHTML = checkSections.join('');
        wireAskTriggers(checksCol);
        checksCol.querySelectorAll('.build-open-guide-btn').forEach((btn) => {
          btn.addEventListener('click', () => window.POE2_OPEN_GUIDE_SUBTAB?.(btn.dataset.guideJump || 'runes'));
        });
      }

      // RIGHT COLUMN OF SUBTAB 3: Swappable Build Choices + Tattoos + Basic Runes (Permanent Buffs Checklist lives in PoE2 Guide!)
      const sideParts = [];
      sideParts.push('<div class="build-card-title">★ Swappable Build Choices, Tattoos &amp; Socket Picks</div>');
      sideParts.push(`
        <div class="build-side-group" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <div class="small muted">All permanent one-time Campaign Buffs (Cold/Fire/Light Res, +Life, +Spirit, +Skill Points) are tracked automatically in one place inside <strong>PoE2 Guide</strong>.</div>
          <button type="button" class="btn btn-secondary btn-sm build-open-guide-btn" data-guide-jump="buffs">★ Open Permanent Buffs Tracker ↗</button>
        </div>
      `);
      if (p?.buffsAndTattoos) {
        sideParts.push(`<div class="build-buff-ai-note small">${renderCleanMarkdown(p.buffsAndTattoos)}</div>`);
      }
      if (a?.runeRecs?.length) {
        sideParts.push(`
          <div class="build-side-group">
            <div class="small gold-text"><strong>Quick Socket Fixes Right Now</strong></div>
            ${a.runeRecs.map((r) => `<div class="small">• <strong>${esc(r.label)}</strong> — <span class="muted">${esc(r.reason)}</span></div>`).join('')}
          </div>
        `);
      }
      if (a?.tattooAdvice) {
        sideParts.push(`
          <div class="build-side-group">
            <div class="small gold-text"><strong>Act 4 Halls of the Dead Tattoos (Swappable)</strong></div>
            <div class="small">• Fire Shrine: ${esc(a.tattooAdvice.fire)}</div>
            <div class="small">• Cold Shrine: ${esc(a.tattooAdvice.cold)}</div>
            <div class="small">• Light Shrine: ${esc(a.tattooAdvice.lightning)}</div>
          </div>
        `);
      }
      const swappableList = Array.isArray(a?.swappableBuffs)
        ? a.swappableBuffs
        : (a?.permanentBuffs || []).filter((b) => b.swappable);
      for (const buff of swappableList) {
        sideParts.push(`
          <details class="build-buff-details">
            <summary>${esc(buff.name)} <span class="pill">Swappable</span></summary>
            <div class="small muted" style="margin:3px 0;">${esc(buff.location)}</div>
            ${buff.options.map((o) => `<div class="small">• <strong>${esc(o.label)}</strong> — <span class="muted">${esc(o.note)}</span></div>`).join('')}
            <button class="btn btn-secondary btn-sm build-ask-trigger" style="margin-top:5px;" data-chip-type="Buff" data-tag="${esc(buff.name)}">💬 Ask Build Coach</button>
          </details>
        `);
      }
      if (a?.removedEaBuffNote) {
        sideParts.push(`<div class="build-ea-note">ℹ️ ${esc(a.removedEaBuffNote)}</div>`);
      }
      sideCol.innerHTML = sideParts.join('');
      sideCol.querySelectorAll('.build-open-guide-btn').forEach((btn) => {
        btn.addEventListener('click', () => window.POE2_OPEN_GUIDE_SUBTAB?.(btn.dataset.guideJump || 'buffs'));
      });

      const flashBtn = (btn, label, isErr = false) => {
        if (!btn) return;
        if (!btn.dataset.origLabel) btn.dataset.origLabel = btn.textContent;
        const orig = btn.dataset.origLabel;
        if (btn._fbTimer) clearTimeout(btn._fbTimer);
        btn.textContent = label;
        btn.classList.remove('btn-feedback-ok', 'btn-feedback-err');
        btn.classList.add(isErr ? 'btn-feedback-err' : 'btn-feedback-ok');
        btn._fbTimer = setTimeout(() => {
          btn.textContent = orig;
          btn.classList.remove('btn-feedback-ok', 'btn-feedback-err');
          btn._fbTimer = null;
        }, 1600);
      };
      mainCol.querySelectorAll('.build-trade-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!btn.dataset.url || btn.dataset.busy === '1') return;
          if (!btn.dataset.origLabel) btn.dataset.origLabel = btn.textContent;
          btn.dataset.busy = '1';
          btn.disabled = true;
          btn.textContent = '⏳ Opening...';
          try {
            const res = await openTradeListing(btn.dataset.url);
            if (res?.superseded) {
              btn.textContent = btn.dataset.origLabel;
            } else if (res?.ok === false) {
              flashBtn(btn, 'Open Failed', true);
              showToast('Could Not Open Trade', res.error || 'Failed to open Trade listing.');
            } else {
              flashBtn(btn, '✓ Opened Trade');
            }
          } finally {
            btn.disabled = false;
            delete btn.dataset.busy;
          }
        });
      });
      mainCol.querySelectorAll('.build-copy-name-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const nm = btn.dataset.name || '';
          if (!nm) return;
          if (await copyText(nm)) {
            flashBtn(btn, '✓ Copied!');
            showToast('Item Name Copied', `Press / in PoE 2 and Ctrl+V "${nm}" into the in-game Market.`);
          } else {
            flashBtn(btn, 'Copy Failed', true);
          }
        });
      });
      mainCol.querySelectorAll('.build-whisper-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const w = btn.dataset.whisper || '';
          if (!w) return;
          if (await copyText(w)) {
            flashBtn(btn, '✓ Whisper Copied!');
            showToast('Trade Whisper Copied', 'Paste into PoE 2 chat (Enter → Ctrl+V) to whisper seller.');
          } else {
            flashBtn(btn, 'Copy Failed', true);
          }
        });
      });
      wireAskTriggers(mainCol);
      wireAskTriggers(sideCol);
      wireExportCheckboxes(mainCol);
      updateMainSkillGate();
    }

    function renderCoachChips() {
      const tray = $('build-coach-chips');
      if (!tray) return;
      updateChipBadge();
      if (!bState.attachments.length) {
        tray.classList.add('hidden');
        tray.innerHTML = '';
        return;
      }
      tray.classList.remove('hidden');
      tray.innerHTML = bState.attachments
        .map((c) => `
          <span class="coach-chip" title="${esc(isOutdatedChip(c) ? `${OUTDATED_WHY}. Build Coach gets this without the old numbers.` : c.detail || c.label)}">
            ${isOutdatedChip(c) ? '⚠' : '📎'} <strong>${esc(c.type)}:</strong> ${esc(c.label)}
            <button data-remove-chip="${esc(c.id)}" title="Remove">✕</button>
          </span>
        `)
        .join('');
      tray.querySelectorAll('[data-remove-chip]').forEach((btn) => {
        btn.addEventListener('click', () => {
          bState.attachments = bState.attachments.filter((c) => c.id !== btn.dataset.removeChip);
          renderCoachChips();
        });
      });
    }

    function renderHistoryPanel() {
      const panel = $('build-history-panel');
      const countEl = $('build-history-count');
      const history = bState.memory?.recommendationHistory || [];
      const dreamNotes = bState.memory?.dreamNotes || [];
      if (countEl) countEl.textContent = String(history.length);
      if (!panel) return;
      panel.innerHTML = `
        <div class="small gold-text" style="margin-bottom:4px;"><strong>📜 Recommendation History (${history.length})</strong></div>
        ${history.length
          ? history.slice(0, 15).map((h) => `
              <div class="build-lab-row">
                <div class="small">
                  <span class="pill">${esc(h.kind)}</span>
                  <strong>${esc(h.summary)}</strong>
                  <span class="muted"> · ${new Date(h.at).toLocaleString()}</span>
                  ${h.detail ? `<div class="muted" style="font-size:10.5px;">${esc(h.detail)}</div>` : ''}
                </div>
              </div>
            `).join('')
          : '<div class="small muted">No saved recommendations yet — generate a Shopping Plan or chat with Build Coach!</div>'}
        ${dreamNotes.length ? `
          <div class="small gold-text" style="margin-top:8px;"><strong>🧠 Saved Player Memory Notes (${dreamNotes.length})</strong></div>
          <div class="small muted">${dreamNotes.map((n) => `• ${esc(n)}`).join('<br/>')}</div>
        ` : ''}
      `;
    }

    function coachWarningPreview(value, warnings) {
      if (!Array.isArray(warnings) || !warnings.length) return '';
      // Only fixed server wording and bounded attribute numbers belong in a visible notification.
      if (typeof value === 'string' && value.length <= 170 &&
          (/^Check before changing this gem: \d{1,6} (?:Strength|Dexterity|Intelligence) needed; -?\d{1,6} available\.$/.test(value) ||
           /^Check before changing this gem: character level \d{1,4} needed; \d{1,4} available\.$/.test(value) ||
           ['Check before swapping: the local calculation found a loss or an unmet requirement.',
            'Check before swapping: the local calculation did not show an upgrade.',
            'Check Build Coach before making these changes. Some recommendations could not be verified.'].includes(value))) return value;
      return 'Check Build Coach before making these changes.';
    }

    function renderCoachVerifiedSimsHtml(verifiedSims, verificationChecks) {
      if (!Array.isArray(verifiedSims) || !verifiedSims.length) return '';
      const planNeedsReview = Array.isArray(verificationChecks) && verificationChecks.length > 0;
      const checks = verifiedSims.filter((v) => !['note', 'history'].includes(v.kind));
      const okCount = checks.filter((v) => v.ok).length;
      const incomplete = okCount < checks.length;
      const rows = verifiedSims.map((v) => `
        <div class="coach-sim-receipt-row ${v.ok ? 'ok' : 'err'}">
          <strong>${v.ok && !v.hasProblems && !planNeedsReview && !incomplete ? '✓' : '⚠'} ${esc(v.label || v.kind || 'Check')}</strong>
          <span class="muted">${esc(v.summary || (v.ok ? 'Verified' : v.error || 'Failed'))}</span>
        </div>
      `).join('');
      if (!checks.length) return `<details class="coach-sim-receipt"><summary>Chat history and notes</summary>${rows}</details>`;
      const cautionCount = checks.filter(v => v.ok && (v.hasProblems || planNeedsReview)).length + (okCount && incomplete ? 1 : 0);
      const headline = cautionCount ? '⚠ Local PoB2 found issues' : okCount ? '✓ Verified in local PoB2' : '⚠ Local PoB2 checks failed';
      return `
        <details class="coach-sim-receipt${okCount ? '' : ' failed'}">
          <summary>${headline} (${okCount}/${checks.length} calculation${checks.length === 1 ? '' : 's'}) ▾</summary>
          <div class="coach-sim-receipt-body">${rows}</div>
        </details>
      `;
    }

    let coachChatClearGen = 0;

    function renderCoachFeedbackNoticeHtml(m) {
      if (m?.feedbackFiled?.title) {
        const tag = m.feedbackFiled.kind === 'bug' ? 'Bug Report' : 'App Suggestion';
        const suffix = m.feedbackFiled.deduped ? ' (already in dev queue)' : ' sent to owner review queue';
        return `<div class="coach-feedback-pill">🛠 Build Coach ${esc(tag)}${suffix}: <strong>${esc(m.feedbackFiled.title)}</strong></div>`;
      }
      if (m?.edition === 'public' && m?.appFeedback?.title) {
        const tag = m.appFeedback.kind === 'bug' ? 'App Bug' : 'App Idea';
        return `
          <div class="coach-feedback-pill">
            <span>🛠 Coach spotted a potential ${esc(tag)} (${esc(m.appFeedback.area || 'app')}): <strong>${esc(m.appFeedback.title)}</strong></span>
            <button type="button" class="btn btn-secondary btn-sm coach-open-gh-issue-btn" data-feedback="${esc(JSON.stringify(m.appFeedback))}">🐛 Review &amp; Report</button>
          </div>
        `;
      }
      return '';
    }

    function renderCoachRecommendedSkillsHtml(rec, msgMeta = null) {
      const names = Array.isArray(rec?.skillNames) ? rec.skillNames.filter(Boolean) : [];
      if (!names.length) return '';
      const charAttr = esc(msgMeta?.forChar || bState.build?.characterName || '');
      const impAttr = esc(msgMeta?.forImportedAt || bState.build?.importedAt || '');
      return `
        <div class="coach-skill-fix-box">
          <span class="small">💎 <strong>Shopper/Lab Main Skill Fix:</strong> Build Coach detected your real main damage skill${names.length > 1 ? 's' : ''} as <strong>${esc(names.join(', '))}</strong>.</span>
          <button type="button" class="btn btn-primary btn-sm coach-fix-skills-btn" data-skills="${esc(JSON.stringify(names))}" data-groups="${esc(JSON.stringify(rec.socketGroupIndices || []))}" data-char="${charAttr}" data-imported-at="${impAttr}">✓ Update Selected Main Skills</button>
        </div>
      `;
    }

    async function applyRecommendedMainSkills(skillNames = [], { socketGroupIndices = [], expectedChar = '', expectedImportedAt = '' } = {}) {
      if (!bState.build || !Array.isArray(skillNames) || !skillNames.length) return false;
      if (expectedChar && bState.build.characterName !== expectedChar) {
        showToast('Different Character Loaded', 'That suggestion was for a different character — re-ask Build Coach for this character.');
        return false;
      }
      if (expectedImportedAt && bState.build.importedAt !== expectedImportedAt) {
        showToast('Build Updated Since Then', 'Your character sheet was re-imported after that message — check Character Snapshot to confirm.');
        return false;
      }
      const selectable = getEnabledSkillGroups(bState.build);
      const matched = [];
      const seen = new Set();
      for (const [pos, nm] of skillNames.slice(0, 4).entries()) {
        const nl = String(nm || '').trim().toLowerCase();
        if (!nl) continue;
        const sameName = selectable.filter((s) => skillMatchesName(s, nl) && !seen.has(Number(s.index)));
        const hit = sameName.find((s) => Number(s.index) === Number(socketGroupIndices[pos])) || sameName[0]
          || selectable.find((s) => String(s.activeSkill?.name || '').toLowerCase().includes(nl));
        if (hit && !seen.has(Number(hit.index))) {
          seen.add(Number(hit.index));
          matched.push(hit);
        }
      }
      if (!matched.length) {
        showToast('Skills Not Found', 'Could not match those skills on the currently loaded character.');
        return false;
      }
      const checkedNames = matched.map((sk) => sk.displayLabel || sk.activeSkill?.name || '').filter(Boolean);
      const checkedGroups = matched.map((sk) => Number(sk.index)).filter((n) => Number.isInteger(n) && n > 0);
      bState.playstyle.primarySkills = checkedNames;
      bState.playstyle.selectedSkillGroups = checkedGroups;
      bState.playstyle.selectedSkillEntries = matched.map((sk) => ({
        index: Number(sk.index),
        name: sk.displayLabel || sk.activeSkill?.name || '',
      }));
      bState.activeLabSkillGroup = checkedGroups[0] || null;
      pruneSupportSelections();
      bumpCalcRev();
      await persistMemoryPatch({ playstyle: bState.playstyle });
      renderCharacterSummary();
      updateMainSkillGate();
      showToast('Main Damage Skills Updated!', `Selected ${checkedNames.join(', ')} for PoB2 Lab & Upgrade Shopper.`);
      refreshAnalysis();
      runLabAfterChange();
      return true;
    }

    async function clearActiveCoachChat({ silent = false } = {}) {
      if (bState.loadingChat || clearChatInFlight) {
        if (!silent) showToast('Build Coach Busy', 'Wait for Build Coach to finish replying before clearing chat.');
        return false;
      }
      const curMsgs = bState.memory?.chatMessages || [];
      coachChatClearGen += 1;
      if (!curMsgs.length) {
        if (!silent) showToast('Chat Already Empty', 'No Build Coach messages to clear.');
        return true;
      }
      clearChatInFlight = true;
      try {
        const nextArchive = [...(bState.memory?.chatArchive || []), ...curMsgs];
        const savedOk = await persistMemoryPatch({ chatMessages: [], chatArchive: nextArchive, clearChatExplicit: true });
        renderCoachThread();
        if (!savedOk) {
          if (!silent) showToast('Could Not Clear Chat', 'Failed to save cleared chat to disk — please try again.');
          return false;
        }
        if (!silent) showToast('Build Coach Chat Cleared', 'Earlier messages were archived (searchable anytime) and your Memory Notes stay intact.');
        return true;
      } finally {
        clearChatInFlight = false;
      }
    }

    function shouldAutoScrollCoachThread() {
      const hasMsgs = Boolean((bState.memory?.chatMessages?.length || 0) > 0 || unansweredQuestion);
      const intakeVisible = $('build-coach-intake-card') && !$('build-coach-intake-card').classList.contains('hidden');
      return hasMsgs && !intakeVisible;
    }

    function coachRerunQuestion(message) {
      return message?.role==='assistant' && !message.pendingLocalAgent &&
        message.actualExecutionMode==='solo_auto_council_off' && message.nuanceDetected===true &&
        typeof message.coachQuestion==='string' && message.coachQuestion.length<=16000 ? message.coachQuestion.trim() : '';
    }

    async function rerunCoachWithCouncil(event, button, message, askRerun) {
      if (event.isTrusted!==true || isCoachBusy() || button.disabled) return;
      const question=coachRerunQuestion(message);
      if (!question) return;
      const savedPair=message.savedPairQuestion===question && savedPairNames(question).length===2;
      const mismatch=!savedPair && findAnswerMismatch(message);
      if (mismatch || state.hubSettings?.aiMode!=='api') {
        showToast('Model Council',mismatch || 'Set up the Council models in AI Setup first.'); return;
      }
      button.disabled=true;
      try {
        if (typeof askRerun==='function') await askRerun(question,message);
        else await handleBuildCoachSend({question,answeringFor:message,useCouncilOverride:true});
      } finally {button.disabled=false;}
    }

    function renderCoachReplyActions(m, idx) {
      if (!Number.isSafeInteger(idx) || idx<0) return '';
      const canRerun=coachRerunQuestion(m);
      return m?.role==='assistant' && !m.pendingLocalAgent ? `
            <div class="coach-review-actions">
              ${canRerun ? `<div class="coach-solo-council-notice"><span>Tricky build question · Model Council was off · Answered by ${esc(m.modelLabel || 'one model')} alone.</span>
              <button type="button" class="btn btn-secondary btn-sm coach-run-council-btn" data-msg-idx="${idx}" title="Send the same question to your configured Council models; attachments will not be sent again. Provider charges may apply.">Run Model Council Now</button></div>` : ''}
              <button type="button" class="btn btn-secondary btn-sm coach-correct-btn" data-msg-idx="${idx}" aria-expanded="false">Correct this</button>
              <div class="coach-correction-panel hidden"></div>
            </div>` : '';
    }

    function bindCoachReplyActions(container, messages, askRerun) {
      container.querySelectorAll?.('.coach-correct-btn').forEach(btn=>btn.addEventListener('click',event=>{
        if (event.isTrusted===true) showCoachCorrection(btn,messages[Number(btn.dataset.msgIdx)]);
      }));
      container.querySelectorAll?.('.coach-run-council-btn').forEach(btn=>btn.addEventListener('click',event=>
        rerunCoachWithCouncil(event,btn,messages[Number(btn.dataset.msgIdx)],askRerun)));
    }

    // Keep the archived question local and preserve the same deliberate click,
    // current-character, configured-model and no-attachment rules as the active reply.
    function renderArchivedCouncilReruns(thread) {
      const answers=[];
      const seen=new Set();
      for (const message of [...(bState.memory?.chatArchive || [])].reverse()) {
        const question=coachRerunQuestion(message);
        if (!question || seen.has(question)) continue;
        answers.push([message,question]);
        seen.add(question);
        if (answers.length===5) break;
      }
      if (!answers.length) return;
      const menu=document.createElement('details');
      menu.id='build-coach-archived-council';
      const title=document.createElement('summary');
      title.textContent='Model Council for archived replies';
      menu.appendChild(title);
      for (const [message,question] of answers) {
        const row=document.createElement('p');
        const label=document.createElement('span');
        label.textContent=question.length>140?question.slice(0,139)+'…':question;
        const button=document.createElement('button');
        button.type='button';
        button.className='btn btn-secondary btn-sm';
        button.textContent='Run Model Council Now';
        button.title='Send this question to your configured Council models; attachments will not be sent again. Provider charges may apply.';
        button.addEventListener('click',event=>rerunCoachWithCouncil(event,button,message));
        row.appendChild(label);
        row.appendChild(button);
        menu.appendChild(row);
      }
      thread.appendChild(menu);
    }

    function renderCoachThread({ force = false } = {}) {
      const thread = $('build-coach-thread');
      if (!thread) return;
      const wasNearBottom = window.POE2_SCROLL_CHAT_NEAR_BOTTOM?.(thread) ?? true;
      let scrollAnchor = null;
      const scrollBox = thread.scrollTop > 0 ? thread : (window.POE2_CHAT_SCROLL_PARENT?.(thread) || null);
      if (!force && !wasNearBottom && scrollBox && typeof scrollBox.getBoundingClientRect === 'function') {
        const bTop = scrollBox.getBoundingClientRect().top;
        for (const node of thread.querySelectorAll?.('[data-msg-key]') || []) {
          const rect = node.getBoundingClientRect?.();
          if (rect && rect.bottom > bTop + 1) {
            scrollAnchor = { box: scrollBox, key: node.dataset.msgKey, offset: rect.top - bTop };
            break;
          }
        }
      }
      const msgs = [...(bState.memory?.chatMessages || [])];
      if (unansweredQuestion) msgs.push(unansweredQuestion);
      $('build-coach-starters')?.classList.toggle('hidden', msgs.length > 0);
      if (!msgs.length) {
        thread.innerHTML = `
          <div class="small muted" style="text-align:center;padding:18px;">
            Ask anything about your build — passive paths, support gem synergies, surviving bosses, crafting, auditing your Upgrade Shopper list, or click <strong>💬 Ask Build Coach</strong> on any card in <em>PoB2 Lab</em> or <em>Upgrade Shopper</em>!<br/>
            <span style="opacity:0.85;">Full live access to your local Path of Building 2 calculator · Shared seamlessly with Ask AI Coach mode.</span>
          </div>
        `;
        renderLocalCoachMechanics(thread);
        renderArchivedCouncilReruns(thread);
        return;
      }

      thread.innerHTML = msgs
        .map((m, idx) => {
          const msgKey = `${m.role || ''}|${m.at || ''}|${m.answerId || ''}|${String(m.text || '').slice(0, 48)}`;
          if (m.role === 'user') {
            const viaBadge = m.source === 'ask' ? ' <span class="pill" style="font-size:9px;padding:1px 5px;">via Ask AI</span>' : '';
            return `
              <div class="coach-msg user" data-msg-key="${esc(msgKey)}">
                <div class="coach-msg-meta"><strong>You${viaBadge}</strong><span class="muted">${m.at ? localTimestamp(m.at) : ''}</span></div>
                ${m.attachedLabels?.length ? `<div class="small gold-text" style="margin-bottom:3px;">📎 ${esc(m.attachedLabels.join(' · '))}</div>` : ''}
                <div>${esc(m.text)}</div>
              </div>
            `;
          }
          const {verificationWarnings,verificationPreview}=coachVerificationEvidence(m);
          const verifiedHtml = renderCoachVerifiedSimsHtml(m.verifiedSims,verificationWarnings);
          // The Hub normally appends the detailed checks. Keep the preview
          // visible before quick replies if only structured warnings survived.
          const needsPreview=m.clarifyingQuestions?.length && verificationPreview &&
            !m.text?.includes(verificationPreview) && !m.text?.includes('**Check before making these changes**');
          const skillFixHtml = renderCoachRecommendedSkillsHtml(m.recommendedMainSkills, m);
          const feedbackHtml = renderCoachFeedbackNoticeHtml(m);
          const reviewHtml=renderCoachReplyActions(m,idx);
          const clarifyHtml = Array.isArray(m.clarifyingQuestions) && m.clarifyingQuestions.length
            ? m.clarifyingQuestions.map((cq) => `
                <div class="coach-clarify-box">
                  <div class="small gold-text"><strong>Quick Question:</strong> ${esc(cq.question)}</div>
                  <div class="coach-quick-replies">
                    ${(cq.quickReplies?.length ? cq.quickReplies : cq.options || []).map((qr) => `
                      <button class="btn btn-secondary btn-sm coach-qr-btn" data-msg-idx="${idx}" data-profile-key="${esc(cq.profileKey || '')}" data-reply="${esc(qr)}" data-imported-at="${esc(m.forImportedAt || '')}">${esc(qr)}</button>
                    `).join('')}
                  </div>
                </div>
              `).join('')
            : '';
          const codes = m.pobShareCodes?.length ? m.pobShareCodes : m.pobShareCode ? [{ code: m.pobShareCode }] : [];
          const codeHtml = codes.length
            ? `<div class="form-actions" style="margin-top:6px;">${codes.map(({ code, label }) => `<button class="btn btn-primary btn-sm coach-copy-pob-btn" data-code="${esc(code)}">📋 Copy PoB2 Code${codes.length > 1 && label ? `: ${esc(label)}` : ''}</button>`).join('')}</div>`
            : '';
          const rateHtml = m.answerId
            ? `
              <div class="form-actions" style="margin-top:6px;">
                <button class="btn btn-secondary btn-sm coach-rate-btn" data-ans-id="${esc(m.answerId)}" data-rating="up">👍 Helpful</button>
                <button class="btn btn-secondary btn-sm coach-rate-btn" data-ans-id="${esc(m.answerId)}" data-rating="down" data-msg-idx="${idx}">👎 Not Great</button>
                ${m.canRetrySmarter ? `<button class="btn btn-secondary btn-sm coach-retry-btn" data-msg-idx="${idx}">🧠 Retry with ${esc(m.smarterRetryLabel || 'Smarter AI')}</button>` : ''}
              </div>
            `
            : '';
          return `
            <div class="coach-msg assistant" data-msg-key="${esc(msgKey)}">
              <div class="coach-msg-meta">
                <strong class="gold-text">Build Coach · ${esc(m.modelLabel || 'AI')}</strong>
                <span class="muted">${m.at ? localTimestamp(m.at) : ''}</span>
              </div>
              <div>${renderCleanMarkdown(m.text || '')}</div>
              ${renderGroundingHtml(m)}
              ${verifiedHtml}
              ${skillFixHtml}
              ${codeHtml}
              ${feedbackHtml}
              ${needsPreview ? '<div class="small gold-text">'+esc(verificationPreview)+'</div>' : ''}
              ${clarifyHtml}
              ${rateHtml}
              ${reviewHtml}
            </div>
          `;
        })
        .join('');

      renderLocalCoachMechanics(thread);
      addMessageCopyButtons?.(thread, msgs);
      bindCoachReplyActions(thread,msgs);
      renderArchivedCouncilReruns(thread);
      if (scrollAnchor) {
        const bTop = scrollAnchor.box.getBoundingClientRect().top;
        const target = [...(thread.querySelectorAll?.('[data-msg-key]') || [])].find((n) => n.dataset.msgKey === scrollAnchor.key);
        if (target) scrollAnchor.box.scrollTop = Math.max(0, scrollAnchor.box.scrollTop + (target.getBoundingClientRect().top - bTop) - scrollAnchor.offset);
      }
      if (shouldAutoScrollCoachThread()) {
        if (window.POE2_SCROLL_CHAT_BOTTOM) window.POE2_SCROLL_CHAT_BOTTOM(thread, { force, wasNearBottom });
        else if (force || wasNearBottom) thread.scrollTop = thread.scrollHeight;
      }

      thread.querySelectorAll('.coach-fix-skills-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            const list = JSON.parse(btn.dataset.skills || '[]');
            await applyRecommendedMainSkills(list, {
              socketGroupIndices: JSON.parse(btn.dataset.groups || '[]'),
              expectedChar: btn.dataset.char || '',
              expectedImportedAt: btn.dataset.importedAt || '',
            });
          } catch { /* ignore */ }
        });
      });

      thread.querySelectorAll('.coach-open-gh-issue-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          try {
            const fb = btn.dataset.feedback ? JSON.parse(btn.dataset.feedback) : null;
            if (fb && typeof window.POE2_OPEN_FEEDBACK_REVIEW === 'function') {
              window.POE2_OPEN_FEEDBACK_REVIEW(fb);
              return;
            }
          } catch { /* ignore */ }
        });
      });

      thread.querySelectorAll('.coach-qr-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (isCoachBusy()) return;
          const character = bState.build?.characterName;
          const loadSeq = savedBuildLoadSeq;
          const reply = btn.dataset.reply || '';
          const key = btn.dataset.profileKey || '';
          const prompt=msgs[Number(btn.dataset.msgIdx)];
          if (prompt?.savedPairQuestion) {
            const question=savedPairClarification(prompt.savedPairQuestion,reply);
            if (question && reply) await handleBuildCoachSend({question,answeringFor:prompt});
            else showToast('Comparison unavailable','Check that both saved builds are still available.');
            return;
          }
          const answeringFor = { forChar: character, forImportedAt: btn.dataset.importedAt || '' };
          const mismatch = findAnswerMismatch(answeringFor);
          if (mismatch) {
            showToast('Answer Not Sent', mismatch);
            return;
          }
          if (key === 'deathPattern') {
            bState.playstyle.deathPattern = reply;
            await persistMemoryPatch({ playstyle: bState.playstyle });
          } else if (key === 'farmingGoal') {
            await saveGuidanceGoalPatch({ targetContent: /boss/i.test(reply) ? 'bossing' : /mob|map/i.test(reply) ? 'mapping' : 'balanced' });
          } else if (key === 'buttonComfort') {
            await saveGuidanceGoalPatch({ buttonComfort: /1|2|chill/i.test(reply) ? 'chill' : /combo|many/i.test(reply) ? 'combo' : 'medium' });
          }
          if (bState.build?.characterName !== character || loadSeq !== savedBuildLoadSeq) return;
          handleBuildCoachSend({ question: reply, answeringFor });
        });
      });

      thread.querySelectorAll('.coach-copy-pob-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (await copyText(btn.dataset.code || '')) showToast('PoB2 Code Copied!', 'Paste into Path of Building 2 → Import/Export Build to preview.');
        });
      });

      thread.querySelectorAll('.coach-rate-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await hubFetch('/api/ask/rate', {
              method: 'POST',
              body: JSON.stringify({
                answerId: btn.dataset.ansId,
                rating: btn.dataset.rating,
                askedBy: state.clientConfig?.playerName || 'Exile',
                clientId: state.clientConfig?.clientId || null,
              }),
            });
            showToast('Rating Saved', btn.dataset.rating === 'up' ? 'Glad that helped!' : 'Thanks — click Retry for a deeper second opinion!');
          } catch {
            // ignore
          }
        });
      });

      thread.querySelectorAll('.coach-retry-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.msgIdx || -1);
          const msgsList = bState.memory?.chatMessages || [];
          let userMsg = '';
          for (let i = idx - 1; i >= 0; i--) {
            if (msgsList[i]?.role === 'user') { userMsg = msgsList[i].text; break; }
          }
          if (userMsg && !isCoachBusy()) handleBuildCoachSend({ question: userMsg, forceSmarter: true });
        });
      });
    }

    function isCoachBusy() {
      const isBusy = bState.loadingChat || clearChatInFlight;
      if (isBusy) showToast('Build Coach Busy', 'Wait for Build Coach to finish, then click again.');
      return isBusy;
    }

    function renderMiniPassiveTreeSvg() {
      const outline = bState.pobLab?.passiveTreeOutline || bState.scenarios?.passiveTreeOutline || bState.memory?.passiveTreeOutline || null;
      if (outline && Array.isArray(outline.points) && outline.points.length) {
        const pts = outline.points.slice(0, 350).map((pt) => ({
          x: Math.max(0, Math.min(100, Number(pt?.x) || 0)),
          y: Math.max(0, Math.min(100, Number(pt?.y) || 0)),
          k: ['k', 's', 'n', 'p'].includes(pt?.k) ? pt.k : 'p',
        }));
        const lines = (outline.edges || []).slice(0, 320).map((edge) => {
          const a = Number(edge?.[0]);
          const b = Number(edge?.[1]);
          const p1 = Number.isInteger(a) ? pts[a] : null;
          const p2 = Number.isInteger(b) ? pts[b] : null;
          if (!p1 || !p2) return '';
          return `<line x1="${p1.x}" y1="${p1.y}" x2="${p2.x}" y2="${p2.y}" stroke="#d4a24c" stroke-opacity="0.48" stroke-width="0.9"/>`;
        }).join('');
        const dots = pts.map((pt) => {
          const r = pt.k === 'k' ? 2.8 : pt.k === 's' ? 2.6 : pt.k === 'n' ? 2.0 : 1.1;
          const fill = pt.k === 'k' ? '#ffcf5c' : pt.k === 's' ? '#66b3ff' : pt.k === 'n' ? '#f5d48e' : '#b89b63';
          return `<circle cx="${pt.x}" cy="${pt.y}" r="${r}" fill="${fill}"/>`;
        }).join('');
        return `<svg class="build-tree-svg" viewBox="0 0 100 100" preserveAspectRatio="xMidYMid meet" aria-label="Allocated passive tree outline">${lines}${dots}</svg>`;
      }
      const nodeCount = Number(bState.build?.passiveNodeCount || (bState.build?.passiveNodes?.length || 0));
      return `<div class="build-tree-svg" style="display:flex;align-items:center;justify-content:center;padding:8px;text-align:center;font-size:10.5px;color:#b8afa0;">${nodeCount ? `${nodeCount} passive nodes allocated.<br/>Refresh PoB2 Lab once to draw tree shape.` : 'No passive tree outline yet.'}</div>`;
    }

    function renderCoachFreshnessBanner() {
      const box = $('build-coach-freshness-wrap');
      if (!box) return;
      if (!bState.build) {
        box.classList.add('hidden');
        return;
      }
      const importedAt = bState.build.importedAt ? new Date(bState.build.importedAt) : null;
      const liveLevel = getLiveCharLevel() || 0;
      const savedLevel = Number(bState.build.level || 0);
      const leveledUp = liveLevel > savedLevel && savedLevel > 0;
      const ageMs = importedAt ? Date.now() - importedAt.getTime() : 99999999;
      const recentlyConfirmed = bState.freshnessConfirmedAt && Date.now() - bState.freshnessConfirmedAt < 30 * 60 * 1000 && !leveledUp;
      if (recentlyConfirmed) {
        box.classList.add('hidden');
        return;
      }

      box.classList.remove('hidden');
      box.classList.toggle('stale-alert', leveledUp || ageMs > 4 * 60 * 60 * 1000);
      const timeLabel = importedAt ? importedAt.toLocaleString() : 'Unknown time';

      const gearItems = Object.entries(bState.build.equipped || {})
        .filter(([, it]) => it && (it.name || it.baseType))
        .slice(0, 12)
        .map(([slot, it]) => {
          const imps = Array.isArray(it.implicits) ? it.implicits : [];
          const remImps = [...imps];
          const explicits = (Array.isArray(it.mods) ? it.mods : []).filter((m) => {
            const idx = remImps.indexOf(m);
            if (idx >= 0) { remImps.splice(idx, 1); return false; }
            return true;
          });
          const modsTip = [...imps.map((m) => `[Imp] ${m}`), ...(it.runes || []).map((m) => `[Rune] ${m}`), ...explicits].join('\n');
          const label = it.name && it.baseType && it.name !== it.baseType ? `${it.name} (${it.baseType})` : (it.name || it.baseType);
          return `<div title="${esc(modsTip)}"><span class="muted">${esc(slot)}:</span> <strong>${esc(label)}</strong></div>`;
        })
        .join('') || '<div class="muted">No gear imported — in PoB2, make sure to click "Items and Skills" before Generate → Copy.</div>';

      const skillsHtml = (bState.build.skills || [])
        .filter((sk) => sk.activeSkill?.name)
        .slice(0, 8)
        .map((sk) => {
          const sups = (sk.supports || []).map((s) => s.name).filter(Boolean).join(', ');
          return `<div><strong>${esc(sk.activeSkill.name)}</strong>${sups ? ` <span class="muted">(${esc(sups)})</span>` : ''}</div>`;
        })
        .join('') || '<div class="muted">No skills imported.</div>';

      box.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <div class="small">
            ${leveledUp
              ? `<strong style="color:#fca5a5;">⚠ You're Level ${liveLevel} now, but your saved build is Level ${savedLevel}!</strong> `
              : `<strong class="gold-text">Quick Check Before Asking:</strong> `}
            Saved build is from <strong>${esc(timeLabel)}</strong>. Changed any gear, skills, or passives since then?
          </div>
          <div class="form-actions">
            <button id="build-fresh-update-btn" class="btn btn-primary btn-sm">Update Character Sheet (Opens PoB)</button>
            <button id="build-fresh-ok-btn" class="btn btn-secondary btn-sm">Looks Up to Date</button>
          </div>
        </div>
        <details style="margin-top:6px;">
          <summary class="small gold-text" style="cursor:pointer;">Not sure? Peek at your saved gear, skills &amp; passive tree outline ▾</summary>
          <div class="build-peek-grid small">
            <div><div class="gold-text" style="font-weight:700;margin-bottom:3px;">Equipped Gear</div>${gearItems}</div>
            <div><div class="gold-text" style="font-weight:700;margin-bottom:3px;">Skills &amp; Supports</div>${skillsHtml}</div>
            <div>
              <div class="gold-text" style="font-weight:700;margin-bottom:3px;">Passive Tree Outline (${bState.build.passiveNodeCount || 0} pts)</div>
              ${renderMiniPassiveTreeSvg()}
            </div>
          </div>
        </details>
      `;

      $('build-fresh-update-btn')?.addEventListener('click', event => updateCharacterSheet(event?.currentTarget || $('build-fresh-update-btn')));
      $('build-fresh-ok-btn')?.addEventListener('click', () => {
        bState.freshnessConfirmedAt = Date.now();
        box.classList.add('hidden');
      });
    }

    async function handleGoalQuickAction(goal) {
      if (!requireMainSkillSelected('use Quick Help')) return;
      if (bState.loadingGoal) return;
      const box = $('build-goal-result');
      const goalAmtInput = $('build-goal-budget-input');
      const rawGoalAmt = goalAmtInput?.value.trim() || '';
      const rawGoalCur = $('build-goal-budget-currency')?.value || 'ex';
      const parsedGoalNum = Number(rawGoalAmt);
      const hasExplicitCustomGoalBudget = isAmount(rawGoalAmt);
      // A number field with unreadable text in it reports an empty value.
      if (goal === 'budget' && !hasExplicitCustomGoalBudget && (rawGoalAmt || goalAmtInput?.validity?.badInput || !hasValidBudget())) {
        showToast('Enter a Budget', 'The budget for Quick Goal Help needs an amount above 0.');
        goalAmtInput?.focus();
        return;
      }
      const budgetText = goal !== 'budget' ? '' : hasExplicitCustomGoalBudget ? `${parsedGoalNum} ${rawGoalCur}` : getEffectiveBudget();
      const goalMode = $('build-goal-mode-select')?.value || '';
      const turnImportedAt = bState.build?.importedAt || '';
      const turnAdviceRev = adviceRev;
      const planOptions = bState.aiPlan?.shoppingOptions;
      const myGoalRun = ++goalRunSeq;
      bState.loadingGoal = true;
      bState.goalResult = null;
      if (box) {
        box.classList.remove('hidden');
        box.innerHTML = '<div class="small gold-text">⚙️ Reviewing your PoB2 Lab &amp; Upgrade Shopper options...</div>';
      }

      try {
        const res = await fetchForLoadedBuild('/api/build/goal-triage', {
          method: 'POST',
          body: JSON.stringify({
            askedBy: state.clientConfig?.playerName || 'Exile',
            clientId: state.clientConfig?.clientId || null,
            goal,
            mode: goalMode,
            budgetText,
            build: currentBuildPayload(bState.build, bState.playstyle),
            pobLab: getCurrentLab(),
            shopperPlan: getPlanForAi(),
            playstyle: getPlaystyleForAi(),
            league: getCurrentLeague(),
          }),
        });
        if (myGoalRun !== goalRunSeq) return;
        if (bState.build?.importedAt !== turnImportedAt || adviceRev !== turnAdviceRev) {
          if (box) box.innerHTML = '<div class="small" style="color:#fcd34d;">Your build, level or settings changed while Quick Help was working, so its answer no longer fits. Click a goal again for a fresh one.</div>';
          return;
        }
        bState.goalResult = { res, goal, customBudgetObj: goal === 'budget' && hasExplicitCustomGoalBudget ? { amount: String(parsedGoalNum), currency: rawGoalCur } : null, calcRev, planOptions };
        renderGoalQuickResult();
      } catch (err) {
        if (myGoalRun !== goalRunSeq) return;
        window.POE2_REPORT_AUTO_ERROR?.({ source: 'build-goal-triage', action: 'goal:error', error: err, context: { goal, budgetText } });
        if (box) {
          box.innerHTML = `<div class="small" style="color:#fca5a5;">Could not run quick triage: ${esc(err.message)}</div>`;
        }
      } finally {
        if (myGoalRun === goalRunSeq) bState.loadingGoal = false;
      }
    }

    function renderGoalQuickResult() {
      const box = $('build-goal-result');
      if (!box || !bState.goalResult?.res) return;
      const { res, goal, customBudgetObj, planOptions } = bState.goalResult;
      const recs = Array.isArray(res.recommendations) ? res.recommendations : [];
      const isForOldPlan = planOptions !== bState.aiPlan?.shoppingOptions && recs.some((r) => r.actionTab === 'shopper');
      const outdatedWhy = isCurrent(bState.goalResult) ? isForOldPlan && 'made before your newest Shopper plan' : OUTDATED_WHY.toLowerCase();
      box.classList.remove('hidden');
      box.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px;">
          <div class="small"><strong class="gold-text">⚡ ${esc(res.headline || 'Best immediate moves:')}</strong> <span class="muted">(${esc(res.modelLabel || 'Triage')})</span></div>
          <button id="build-goal-close-btn" class="icon-btn small-close" title="Close">✕</button>
        </div>
        ${outdatedWhy ? `<div class="shopper-warn-bar">⚠ Outdated: ${outdatedWhy}. Click a goal again for a fresh answer.</div>` : ''}
        ${res.agentQueueWarning ? `<div class="shopper-notice-bar">⚠ ${esc(res.agentQueueWarning)}</div>` : ''}
        ${recs.map((r) => `
          <div class="build-goal-item">
            <div class="small">
              <span class="pill">${esc(r.source || 'PoB2 Lab')}</span>
              <strong>${esc(r.title)}</strong>
              <div class="muted" style="font-size:10.5px;">${esc(r.detail || '')}</div>
            </div>
            <button class="btn btn-secondary btn-sm build-goal-jump-btn" data-tab="${esc(r.actionTab || 'lab')}">View in ${r.actionTab === 'shopper' ? 'Shopper' : 'PoB2 Lab'} →</button>
          </div>
        `).join('')}
        <div class="form-actions" style="margin-top:6px;justify-content:space-between;align-items:center;">
          <span class="muted small">If those don't sound right, tell Build Coach what's happening for a deeper look:</span>
          <button id="build-goal-escalate-btn" class="btn btn-primary btn-sm">💬 Ask Build Coach Instead</button>
        </div>
      `;

      box.insertAdjacentHTML('beforeend', renderGroundingHtml(res));
      $('build-goal-close-btn')?.addEventListener('click', () => {
        bState.goalResult = null;
        box.classList.add('hidden');
      });
      box.querySelectorAll('.build-goal-jump-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const tab = btn.dataset.tab === 'shopper' ? 'shopper' : 'lab';
          if (tab === 'shopper' && goal === 'budget' && customBudgetObj && customBudgetObj.amount) {
            bState.budget = 'custom';
            bState.customBudgetAmount = customBudgetObj.amount;
            const curSel = $('build-custom-budget-currency');
            const matchedOpt = curSel
              ? Array.from(curSel.options).find((o) => o.value.toLowerCase() === String(customBudgetObj.currency || '').toLowerCase())
              : null;
            bState.customBudgetCurrency = matchedOpt ? matchedOpt.value : 'ex';
            if ($('build-budget-select')) $('build-budget-select').value = 'custom';
            $('build-custom-budget-row')?.classList.remove('hidden');
            if ($('build-custom-budget-amount')) $('build-custom-budget-amount').value = bState.customBudgetAmount;
            if (curSel && matchedOpt) curSel.value = matchedOpt.value;
            renderInstantAnalysisAndPlan();
          }
          switchSubTab(tab);
        });
      });
      $('build-goal-escalate-btn')?.addEventListener('click', () => {
        switchSubTab('coach');
        const inp = $('build-ask-input');
        if (inp) {
          inp.value = res.coachPromptSuggestion || '';
          inp.focus();
        }
      });
    }

    function renderAll({ resetChatScroll = false } = {}) {
      renderCharacterSummary();
      renderLabView();
      renderInstantAnalysisAndPlan();
      renderCoachFreshnessBanner();
      renderCoachChips();
      renderHistoryPanel();
      renderCoachIntake();
      renderCoachThread({ force: resetChatScroll });
      renderFeatureAnswers();
      updateMainSkillGate();
    }

    // Quick Help and Shopper replies from the player's own agent live in the character's memory, so they are
    // still here after a restart, a tab change or a visit to another character.
    const FEATURE_ANSWER_PANELS = {
      goalTriage: { boxId: 'build-goal-agent-answers', title: 'Quick Goal Help', subTab: 'lab' },
      upgradeShopper: { boxId: 'build-shopper-agent-answers', title: 'Upgrade Shopper', subTab: 'shopper' },
    };
    const openFeatureAnswers = new Set();

    function renderFeatureAnswers() {
      for (const [feature, panel] of Object.entries(FEATURE_ANSWER_PANELS)) {
        const box = $(panel.boxId);
        if (!box) continue;
        const answers = (bState.build && bState.memory?.featureAnswers?.[feature]) || [];
        box.classList.toggle('hidden', !answers.length);
        box.innerHTML = answers.map((a) => {
          const key = `${feature}|${a.questionId}`;
          const answeredAt = Date.parse(a.answeredAt || a.savedAt || '');
          const meta = [
            a.title || panel.title,
            Number.isFinite(answeredAt) ? new Date(answeredAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '',
            a.league && a.league !== getCurrentLeague() ? `League: ${a.league}` : '',
          ].filter(Boolean).join(' · ');
          return `
            <details class="build-agent-answer" data-answer-key="${esc(key)}"${openFeatureAnswers.has(key) ? ' open' : ''}>
              <summary><strong>🤖 ${esc(a.agentName || 'Local AI Agent')}</strong> <span class="muted small">${esc(meta)}</span></summary>
              <div class="build-agent-answer-body">${renderCleanMarkdown(a.answer)}</div>
            </details>
          `;
        }).join('');
        box.querySelectorAll('.build-agent-answer').forEach((el) => {
          el.addEventListener('toggle', () => {
            if (el.open) openFeatureAnswers.add(el.dataset.answerKey);
            else openFeatureAnswers.delete(el.dataset.answerKey);
          });
        });
      }
    }

    function updateShopperProgressDom() {
      const bar = $('shopper-sim-progress-bar');
      if (!bar) return;
      if (bState.shopperSimActive && bState.shopperSimProgress) {
        bar.textContent = `⚙️ Testing live Trade listings in your local Path of Building 2 (${bState.shopperSimProgress.done}/${bState.shopperSimProgress.total}) — DPS & EHP badges appear automatically as each finishes...`;
        bar.classList.remove('hidden');
      } else {
        bar.textContent = '';
        bar.classList.add('hidden');
        document.querySelectorAll('.listing-sim-slot').forEach((slotEl) => {
          if (slotEl.textContent.includes('Checking in local PoB2')) slotEl.innerHTML = '';
        });
      }
    }

    function updateSingleListingBadgeDom(simDomId, listing) {
      if (!simDomId) return;
      const slotEl = document.querySelector(`.listing-sim-slot[data-sim-badge-id="${simDomId}"]`);
      if (slotEl) {
        slotEl.innerHTML = renderListingSimBadgeHtml(listing);
      }
      if (listing?.pobSim?.ok) {
        const askBtn = document.querySelector(`.build-ask-trigger[data-sim-ask-id="${simDomId}"]`);
        if (askBtn) {
          askBtn.dataset.detail = formatSimDetailForCoach(listing.pobSim);
          askBtn.dataset.calcRev = String(listing.calcRev);
        }
      }
    }

    /** Tests every listing of one item that has no current result yet and is not part of the running check of the plan. */
    async function simulateExtraListingsInLocalPob(optKey, itemIdx, itemObj) {
      const { build } = bState;
      const ps = { ...bState.playstyle };
      const expectedRev = calcRev;
      const myPlanGen = shopperRunGen;
      const selectedSkillGroups = getResolvedSelectedSkillGroups();
      if (bState.shopperPlanStale) return;
      if (itemObj._checkingMoreRev === expectedRev) {
        itemObj._checkAgain = true;
        return;
      }
      if (!build?.rawXml || !selectedSkillGroups.length || !bState.engineStatus?.available || !api.pobEngineSimulateItem) return;
      const campCtx = detectCampaignContext();
      const isStale = () =>
        myPlanGen !== shopperRunGen ||
        calcRev !== expectedRev ||
        bState.build?.characterName !== build.characterName ||
        // A new plan can arrive while this item of the old one is being tested.
        bState.aiPlan?.shoppingOptions?.[optKey]?.items?.[itemIdx] !== itemObj;
      itemObj._checkingMoreRev = expectedRev;
      try {
        for (const { l, origIdx } of partitionItemListings(itemObj.liveListings, ps.tradeMode).filtered) {
          if (isCurrent(l) || listingsBeingChecked.has(l) || l.priceFixRisk?.likelyFixed) continue;
          let sim = { ok: false, error: 'Item mod text unavailable from Trade API' };
          if (l.rawItemText) {
            sim = await api.pobEngineSimulateItem({
              characterName: build.characterName,
              rawXml: build.rawXml,
              slot: itemObj.slot || '',
              itemText: l.rawItemText,
              waystoneTier: getEffectiveWaystoneTier(ps),
              campaignAct: campCtx.actNum || undefined,
              liveCharLevel: getLiveCharLevel(),
              farmingGoal: ps.farmingGoal || 'balanced',
              focusTick: getEffectiveFocusTick(ps),
              selectedSkillGroups,
            }).catch((err) => ({ ok: false, error: err?.message }));
          }
          if (isStale()) return;
          l.pobSim = sim?.ok ? sim : null;
          l.pobSimError = sim?.ok ? null : sim?.error || 'PoB2 could not simulate this item';
          l.calcRev = expectedRev;
          updateSingleListingBadgeDom(`${optKey}_${itemIdx}_${origIdx}`, l);
        }
      } finally {
        if (itemObj._checkingMoreRev === expectedRev) {
          itemObj._checkingMoreRev = null;
          if (!isStale() && itemObj._checkAgain) {
            itemObj._checkAgain = false;
            await simulateExtraListingsInLocalPob(optKey, itemIdx, itemObj);
          }
        }
      }
    }

    /** Tests the listings of the plan on screen with the current skills. */
    function testPlanListings({ keepResults = false } = {}) {
      const { build, aiPlan } = bState;
      const selectedSkillGroups = getResolvedSelectedSkillGroups();
      if (!aiPlan || bState.shopperPlanStale || !build?.rawXml || !selectedSkillGroups.length) return;
      simulatePlanLiveListingsInLocalPob(aiPlan, {
        charName: build.characterName,
        importedAt: build.importedAt,
        rawXml: build.rawXml,
        playstyle: { ...bState.playstyle },
        selectedSkillGroups,
        calcRev,
        keepResults,
      }).catch(() => {});
    }

    /** The purchase type filter can move listings to the top that were never tested. */
    function testListingsNewAtTop() {
      if (bState.loadingPlan || slimModeEnabled()) return;
      const items = Object.values(bState.aiPlan?.shoppingOptions || {}).flatMap((opt) => (Array.isArray(opt?.items) ? opt.items : []));
      const isUntested = ({ l, collapsedPriceFix }) => !collapsedPriceFix && l.calcRev === undefined && !listingsBeingChecked.has(l);
      if (items.some((item) => partitionItemListings(item?.liveListings, bState.playstyle.tradeMode).primaryEntries.some(isUntested))) testPlanListings({ keepResults: true });
    }

    /** No new plan came, so the one on screen stays and gets the rest of its listing checks. */
    function returnToShownPlan() {
      const { wereRunning, rev } = checksBeforeNewPlan;
      const isRevSame = calcRev === rev;
      if (wereRunning || (!isRevSame && !slimModeEnabled())) testPlanListings({ keepResults: isRevSame });
      else testListingsNewAtTop();
      renderInstantAnalysisAndPlan();
    }

    async function simulatePlanLiveListingsInLocalPob(plan, pinned = null) {
      const charName = pinned?.charName || bState.build?.characterName || '';
      const importedAt = pinned?.importedAt || bState.build?.importedAt || '';
      const rawXml = pinned?.rawXml || bState.build?.rawXml || '';
      const ps = pinned?.playstyle || bState.playstyle || {};
      const expectedRev = pinned?.calcRev ?? calcRev;
      const selectedSkillGroups = Array.isArray(pinned?.selectedSkillGroups)
        ? pinned.selectedSkillGroups
        : getResolvedSelectedSkillGroups();

      if (!plan?.shoppingOptions || !rawXml || !bState.engineStatus?.available || !api.pobEngineSimulateItem) {
        return;
      }
      const myRunId = ++shopperSimRunId;
      showBundleResult(null);
      const opts = plan.shoppingOptions;
      const optionBItemsForBundle = [];
      const optionBExpectedSlots = Array.isArray(opts?.B?.items) ? opts.B.items.length : 0;
      const isStale = () =>
        myRunId !== shopperSimRunId ||
        calcRev !== expectedRev ||
        bState.build?.characterName !== charName ||
        bState.build?.importedAt !== importedAt;

      const activeMode = ps.tradeMode || 'both';
      const simTargetsByKey = new Map();
      const runTargets = new Set();
      let totalListings = 0;
      for (const k of ['A', 'B', 'C', 'D']) {
        const opt = opts[k];
        if (!opt || !Array.isArray(opt.items)) continue;
        opt.items.forEach((item, itemIdx) => {
          const { primaryEntries } = partitionItemListings(item?.liveListings || [], activeMode, 3);
          const cleanPrimary = primaryEntries.filter((e) => !e.collapsedPriceFix).slice(0, shopperPrimaryBatchSize());
          simTargetsByKey.set(`${k}_${itemIdx}`, cleanPrimary);
          cleanPrimary.forEach(({ l }) => runTargets.add(l));
          totalListings += cleanPrimary.length;
        });
      }
      if (!totalListings) return;

      const testListing = async (slot, itemText) => {
        if (!itemText) return { ok: false, error: 'Item mod text unavailable from Trade API' };
        try {
          const shopCampCtx = detectCampaignContext();
          const sim = await api.pobEngineSimulateItem({
            characterName: charName,
            rawXml,
            slot,
            itemText,
            waystoneTier: getEffectiveWaystoneTier(ps),
            campaignAct: shopCampCtx.actNum || undefined,
            liveCharLevel: getLiveCharLevel(),
            farmingGoal: ps.farmingGoal || 'balanced',
            focusTick: getEffectiveFocusTick(ps),
            selectedSkillGroups: selectedSkillGroups.length ? selectedSkillGroups : undefined,
          });
          return sim?.ok ? sim : { ok: false, error: sim?.error || 'PoB2 could not simulate this item' };
        } catch (simErr) {
          return { ok: false, error: simErr?.message || 'Simulation error' };
        }
      };

      let doneListings = 0;
      listingsBeingChecked = runTargets;
      bState.shopperSimActive = true;
      bState.shopperSimProgress = { done: 0, total: totalListings };
      updateShopperProgressDom();

      try {
        for (const k of ['A', 'B', 'C', 'D']) {
          const opt = opts[k];
          if (!opt || !Array.isArray(opt.items)) continue;
          for (let itemIdx = 0; itemIdx < opt.items.length; itemIdx++) {
            const item = opt.items[itemIdx];
            const cleanEntries = simTargetsByKey.get(`${k}_${itemIdx}`) || [];
            let addedItemToBundleB = false;
            for (const ent of cleanEntries) {
              if (isStale()) return;
              const l = ent.l;
              if (!pinned?.keepResults || !isCurrent(l)) {
                l.pobSim = null;
                l.pobSimError = null;
                const sim = await testListing(item.slot || '', l.rawItemText);
                if (isStale()) return;
                if (sim.ok) l.pobSim = sim;
                else l.pobSimError = sim.error;
                l.calcRev = expectedRev;
              }
              if (k === 'B' && l.pobSim && !addedItemToBundleB) {
                addedItemToBundleB = true;
                optionBItemsForBundle.push({ slot: item.slot || '', itemText: l.rawItemText });
              }
              doneListings += 1;
              bState.shopperSimProgress = { done: doneListings, total: totalListings };
              updateSingleListingBadgeDom(`${k}_${itemIdx}_${ent.origIdx}`, l);
              updateShopperProgressDom();
            }
          }
        }

        if (!isStale() && optionBItemsForBundle.length >= 2 && api.pobEngineSimulateBundle) {
          try {
            const shopCampCtx = detectCampaignContext();
            const shopLiveLvl = getLiveCharLevel();
            const bSim = await api.pobEngineSimulateBundle({
              characterName: charName,
              rawXml,
              items: optionBItemsForBundle,
              waystoneTier: getEffectiveWaystoneTier(ps),
              campaignAct: shopCampCtx.actNum || undefined,
              liveCharLevel: shopLiveLvl,
              farmingGoal: ps.farmingGoal || 'balanced',
              focusTick: getEffectiveFocusTick(ps),
              selectedSkillGroups: selectedSkillGroups.length ? selectedSkillGroups : undefined,
            });
            if (!isStale() && bSim?.ok) showBundleResult({ ...bSim, expectedSlots: optionBExpectedSlots, calcRev: expectedRev });
          } catch {
            // ignore
          }
        }
      } finally {
        if (myRunId === shopperSimRunId) {
          bState.shopperSimActive = false;
          bState.shopperSimProgress = null;
          listingsBeingChecked = new Set();
          logBuildAction('shop:sim-done', { doneListings, totalListings, hasBundleSim: Boolean(bState.bundleSimB?.ok) });
          updateShopperProgressDom();
        }
      }
    }

    // What the next Shopper run would follow: typed text first, then the linked guide.
    function getRequestedTargetInput() {
      return $('build-target-input')?.value.trim() || bState.targetBuildInput || '';
    }

    let targetBuildSaveSeq = 0;
    // Makes a guide (or none, with empty text) the loaded build's target and saves just those two fields.
    // Resolves false when a newer Link, Clear or build load took over meanwhile; throws when it was not saved.
    async function linkTargetGuide(input, label) {
      const opSeq = ++targetBuildSaveSeq;
      const loadSeq = savedBuildLoadSeq;
      const showTarget = (nextInput, nextLabel) => {
        bState.targetBuildInput = nextInput;
        bState.targetBuildLabel = nextLabel;
        syncTargetUi();
      };
      showTarget(input, label);
      for (let attempt = 0; bState.build; attempt += 1) {
        const saved = await api.pobSaveBuild({
          characterName: bState.build.characterName,
          _atomicPatch: { targetBuildInput: input, targetBuildLabel: label },
          _expectedSaveRev: bState.build.saveRev,
        }).catch((err) => ({ ok: false, error: err?.message }));
        if (opSeq !== targetBuildSaveSeq || loadSeq !== savedBuildLoadSeq) return false;
        if (saved?.stale && saved.currentBuild) {
          adoptNewerSavedCopy(saved);
          // Still the player's newest choice of guide, so it goes on top of the copy that got in first.
          if (attempt === 0) continue;
        }
        if (saved?.ok !== true) {
          showTarget(bState.build.targetBuildInput || '', bState.build.targetBuildLabel || '');
          throw new Error(saved?.error || 'The build could not be saved.');
        }
        bState.build = saved.build;
        break;
      }
      return true;
    }

    let guideReadSeq = 0;
    async function handleSaveTargetBuild() {
      const raw = $('build-target-input')?.value.trim() || '';
      const st = $('build-advisor-status');
      const loadSeq = savedBuildLoadSeq;
      const opSeq = ++targetBuildSaveSeq;
      let label = '';
      let unreadNote = '';
      const readSeq = raw ? ++guideReadSeq : 0;
      // This run ends without a result of its own to show.
      const dropReadingNotice = () => {
        if (readSeq && readSeq === guideReadSeq) st.classList.add('hidden');
      };
      if (raw) {
        st.textContent = 'Reading your Build Guide link / Target PoB2 code...';
        st.classList.remove('hidden');
        let res;
        let readError = '';
        try {
          res = await hubFetch('/api/build/target', {
            method: 'POST',
            body: JSON.stringify({ input: raw }),
          });
        } catch (err) {
          readError = err.message;
        }
        // A newer Link or Clear click reports its own result.
        if (opSeq !== targetBuildSaveSeq) {
          dropReadingNotice();
          return;
        }
        if (loadSeq !== savedBuildLoadSeq) {
          dropReadingNotice();
          showToast('Target Guide Not Linked', 'Another build was opened while the guide was being read, so nothing was linked.');
          return;
        }
        if (readError) {
          st.textContent = `Could not read target guide/PoB: ${readError}`;
          return;
        }
        if (res?.target?.kind === 'invalid') {
          st.textContent = `Could not read target guide/PoB: ${res.target.error || 'This is not a build PoE2 Companion can read.'}`;
          return;
        }
        label = res?.target?.label || raw.slice(0, 60);
        if (res?.target?.kind === 'url' && !res.target.guideExcerpt) unreadNote = ' — the page could not be read, so only an AI with web search can follow it. A Path of Building 2 code always works.';
      }
      try {
        if (!(await linkTargetGuide(raw, label))) {
          dropReadingNotice();
          return;
        }
      } catch (err) {
        if (raw) st.textContent = `Could not save target guide/PoB: ${err.message}`;
        else showToast('Target Guide Not Cleared', err.message);
        return;
      }
      if (!raw) st.textContent = '';
      if (raw) st.textContent = `✓ Linked Target Build: ${label}${unreadNote}`;
      if (bState.aiPlan) {
        bState.targetChangedNotice = bState.planTargetInput !== raw;
        renderInstantAnalysisAndPlan();
      }
    }

    async function handleGeneratePlan() {
      if (!requireMainSkillSelected('shop & generate an Upgrade Plan')) return;
      if (bState.loadingPlan) return;
      if (!hasValidBudget()) {
        showToast('Enter a Budget', 'Your custom budget needs an amount above 0. Enter one, or choose another budget.');
        $('build-custom-budget-amount')?.focus();
        return;
      }
      // The listing checks of the plan on screen make way for the new one.
      checksBeforeNewPlan = { wereRunning: bState.shopperSimActive, rev: calcRev };
      stopListingChecks();

      const myPlanGen = ++shopperRunGen;
      const turnChar = bState.build.characterName;
      const turnLoadSeq = savedBuildLoadSeq;
      const isSameBuildLoaded = () => savedBuildLoadSeq === turnLoadSeq && bState.build?.characterName === turnChar;
      const st = $('build-advisor-status');
      const effBudget = getEffectiveBudget();
      let hasFailed = false;

      bState.loadingPlan = true;
      bState.loadingPlanStage = bState.loadingLab ? 'lab' : 'trade';
      bState.loadingPlanStartedAt = Date.now();
      bState.loadingPlanBudget = effBudget;
      stopShopperElapsedTimer();
      shopperElapsedTimer = setInterval(syncShopperGeneratingUi, 1000);
      switchSubTab('shopper');
      syncShopperGeneratingUi();
      st.classList.remove('hidden');

      try {
        // If user just toggled a skill or focus slider and local PoB2 Lab is still recalculating, wait briefly so AI gets fresh math!
        if (bState.loadingLab) {
          st.textContent = '⏳ Finishing local PoB2 math for your updated skills before shopping...';
          await waitForActiveLabFinish(12000);
          if (myPlanGen !== shopperRunGen) return;
          if (!isSameBuildLoaded()) {
            st.classList.add('hidden');
            return;
          }
          if (!hasSelectedMainSkills()) {
            st.classList.add('hidden');
            requireMainSkillSelected('shop & generate an Upgrade Plan');
            return;
          }
        }

        bState.loadingPlanStage = 'trade';
        syncShopperGeneratingUi();

        const turnBuild = bState.build;
        const turnRev = calcRev;
        const turnAdviceRev = adviceRev;
        const turnTargetSeq = targetBuildSaveSeq;
        const targetInput = getRequestedTargetInput();
        const turnPlaystyle = getPlaystyleForAi();
        const freshPobLab = getCurrentLab();
        logBuildAction('shop:start', {
          budget: effBudget,
          primarySkills: turnPlaystyle.primarySkills || [],
          focusTick: turnPlaystyle.focusTick,
          sliderMode: turnPlaystyle.sliderMode,
          hasFreshLab: Boolean(freshPobLab),
        });
        st.textContent = `Analyzing your PoB2 math & searching live PoE 2 Trade listings for ${effBudget} (Options A, B, C & D)...`;

        const planLeague = getCurrentLeague();
        const res = await fetchForLoadedBuild('/api/build/advise', {
          method: 'POST',
          body: JSON.stringify({
            askedBy: state.clientConfig?.playerName || 'Exile',
            clientId: state.clientConfig?.clientId || null,
            build: currentBuildPayload(turnBuild, turnPlaystyle),
            pobLab: freshPobLab,
            playstyle: turnPlaystyle,
            focusTick: turnPlaystyle.focusTick,
            budget: effBudget,
            league: planLeague,
            targetBuildInput: targetInput,
          }),
        });
        // Only discard if superseded or user switched characters/imported a brand-new build mid-flight!
        if (myPlanGen !== shopperRunGen) return;
        if (!isSameBuildLoaded()) {
          st.classList.add('hidden');
          return;
        }

        // A Quick Gear or Quick Skill update meanwhile leaves the plan useful only as reference, and the returned
        // analysis describes the build as it was before that update.
        const buildUpdated = bState.build.importedAt !== turnBuild.importedAt;
        const changedDuringGen = calcRev !== turnRev || adviceRev !== turnAdviceRev;
        bState.planSkillMismatchNotice = changedDuringGen && !buildUpdated
          ? 'Your skills, filters, level or area changed while this plan was generating. The PoB2 numbers below are for how things are now. Click Shop & Generate Plan again if you want fresh AI picks.'
          : '';
        if (res.analysis && !buildUpdated) bState.analysis = res.analysis;
        // Those numbers and checked items belong to the plan this one replaces.
        showBundleResult(null);
        if (bState.exportSelections.items.size) {
          bState.exportSelections.items.clear();
          $('build-export-drawer')?.classList.add('hidden');
        }
        bState.aiPlan = res.importIncomplete ? null : res.plan
          ? { ...res.plan, calcRev: turnRev, _budget: effBudget, _league: planLeague, _tradeMode: turnPlaystyle.tradeMode || 'both', ...(buildUpdated ? { staleAfterBuildUpdate: true } : {}) }
          : null;
        bState.budgetChangedNotice = effBudget !== getEffectiveBudget();
        bState.leagueChangedNotice = planLeague !== getCurrentLeague();
        bState.tradeModeChangedNotice = (turnPlaystyle.tradeMode || 'both') !== (bState.playstyle.tradeMode || 'both');
        bState.planTargetInput = targetInput;
        bState.targetChangedNotice = getRequestedTargetInput() !== targetInput;
        bState.planQueueWarning = String(res.agentQueueWarning || '');
        bState.shopperPlanStale = buildUpdated;
        bState.planOutdatedCharNotice = buildUpdated
          ? 'You updated your gear or skills while this plan was being made, so it does not include that change. Click Re-Shop Now for fresh picks.'
          : '';
        bState.aiModelLabel = res.modelLabel || '';
        bState.aiSources = res.sources || [];
        bState.aiSearchEntryPoint = res.searchEntryPoint || null;
        logBuildAction('shop:received', {
          options: Object.keys(bState.aiPlan?.shoppingOptions || {}),
          recommendedOption: bState.aiPlan?.recommendedOption || null,
          changedDuringGen,
          parseWarning: Boolean(bState.aiPlan?.parseWarning),
        });

        // Clear loading indicator BEFORE renderAll() so the finished plan renders cleanly with zero flash!
        bState.loadingPlan = false;
        bState.loadingPlanStage = '';
        bState.loadingPlanStartedAt = 0;
        bState.loadingPlanBudget = '';
        stopShopperElapsedTimer();

        if (res.importIncomplete) {
          st.textContent = res.plan?.summary || 'Import your equipped gear before shopping.';
          st.classList.remove('hidden');
          hasFailed = true;
          renderAll();
          return;
        }
        // Render the finished AI plan & live Trade listings IMMEDIATELY — BEFORE persistence awaits or background PoB2 sims!
        renderAll();
        renderGoalQuickResult();
        st.classList.add('hidden');
        if (bState.aiPlan) {
          const hasRec = Boolean(bState.aiPlan.recommendedOption && !bState.aiPlan.noEligibleRecommendation);
          const recKey = hasRec ? bState.aiPlan.recommendedOption : '';
          const recTitle = (hasRec && bState.aiPlan.shoppingOptions?.[recKey]?.title) || bState.aiPlan.summary || 'Upgrade Plan Ready';
          window.POE2_NOTIFY_AI_READY?.({
            badge: '🛒 Upgrade Plan Ready',
            meta: bState.aiModelLabel || 'Upgrade Shopper',
            preview: hasRec ? `Option ${recKey}: ${recTitle}` : recTitle,
            targetTab: 'build',
            targetSubTab: 'shopper',
          });
        }

        // The plan followed this guide, so link it, unless the player linked, cleared or typed another one meanwhile.
        const targetLabel = res.targetBuildInfo?.label || '';
        const targetIsNews = targetInput !== bState.targetBuildInput || targetLabel !== bState.targetBuildLabel;
        if (targetLabel && targetIsNews && !bState.targetChangedNotice && targetBuildSaveSeq === turnTargetSeq) {
          linkTargetGuide(targetInput, targetLabel).catch(() => {});
        }
        if (bState.aiPlan) {
          const hasRec = Boolean(bState.aiPlan.recommendedOption && !bState.aiPlan.noEligibleRecommendation);
          const recKey = hasRec ? bState.aiPlan.recommendedOption : '';
          const recTitle = (hasRec && bState.aiPlan.shoppingOptions?.[recKey]?.title) || bState.aiPlan.summary || 'Upgrade Plan';
          addRecommendationHistory({
            kind: `Shop (${effBudget})`,
            summary: hasRec ? `Recommended Option ${recKey}: ${recTitle}` : `No eligible recommendation: ${recTitle}`,
            detail: bState.aiPlan.recommendedReason || bState.aiPlan.summary || '',
          }).catch(() => {});
        }

        // Now progressively hydrate each live listing's PoB2 DPS/EHP badge in the background using CURRENT selected skills!
        testPlanListings();
      } catch (err) {
        if (myPlanGen !== shopperRunGen || err?.name === 'AbortError') return;
        logBuildAction('shop:error', err?.message || 'Unknown error');
        window.POE2_REPORT_AUTO_ERROR?.({ source: 'build-shopper', action: 'shop:error', error: err, context: { budget: effBudget } });
        st.textContent = `Could not generate plan: ${err.message}`;
        hasFailed = true;
      } finally {
        if (myPlanGen === shopperRunGen) {
          bState.loadingPlan = false;
          bState.loadingPlanStage = '';
          bState.loadingPlanStartedAt = 0;
          bState.loadingPlanBudget = '';
          stopShopperElapsedTimer();
          syncShopperGeneratingUi();
          updateMainSkillGate();
          if (hasFailed) returnToShownPlan();
        }
      }
    }

    // The hub decides how much of it fits into the prompt. A cut here would hide the end of a long answer from the Coach.
    function sanitizeOutboundHistory(list = [], maxChars = 6000) {
      return (Array.isArray(list) ? list : []).map((m) => ({
        role: m?.role === 'user' ? 'user' : 'assistant',
        text: String(m?.text || '').slice(0, maxChars),
        attachedLabels: Array.isArray(m?.attachedLabels) ? m.attachedLabels.slice(0, 8) : undefined,
        at: m?.at || undefined,
      }));
    }

    async function runDreamConsolidation({ clearAfter = true, allowProvider = clearAfter } = {}) {
      if (bState.loadingChat || dreamSaveInFlight) {
        if (allowProvider) showToast('Build Coach Busy', 'Wait for Build Coach to finish replying before saving memory.');
        return;
      }
      if (!bState.build) {
        showToast('Import Character First', 'Import your character before saving Build Coach memory.');
        return;
      }
      const origChar = bState.build.characterName;
      const startLoadSeq = savedBuildLoadSeq;
      const startClearGen = coachChatClearGen;
      const startSavedClearGen = Number(bState.memory?.chatClearGen || 0);
      const isStillLoaded = () => bState.build?.characterName === origChar && savedBuildLoadSeq === startLoadSeq;
      const startMemUpdatedAt = bState.memory?.updatedAt || '';
      const msgs = [...(bState.memory?.chatMessages || [])];
      if (!msgs.length) {
        showToast('No Chat to Save Yet', 'Have a conversation with Build Coach first, then click Save Memory to remember your decisions.');
        return;
      }
      const msgKeyOf = (m) => {
        if (!m || typeof m !== 'object') return '';
        if (m.msgId) return `id:${m.msgId}`;
        if (m.questionId && m.role === 'assistant') return `qid:${String(m.questionId).trim()}`;
        return `raw:${m.role || ''}|${m.at || ''}|${String(m.text || '').slice(0, 120)}`;
      };
      const snapKeySet = new Set(msgs.map(msgKeyOf).filter(Boolean));
      const existingMemory = coachingMemoryContext();
      if (allowProvider) showToast('Saving Build Memory...', `Distilling ${msgs.length} Build Coach messages for ${origChar}.`);
      dreamSaveInFlight = true;
      renderGoalUpdateBanner();
      try {
        const res = await hubFetch('/api/build/dream', {
          method: 'POST',
          body: JSON.stringify({
            characterName: origChar,
            existingNotes: existingMemory.dreamNotes,
            existingMemory,
            chatMessages: sanitizeOutboundHistory(msgs.slice(-30), 2400),
            playstyle: existingMemory.playstyle,
            allowProvider,
          }),
        });
        if (res?.ok) {
          // The player may have opened another character meanwhile. The notes still belong to this one.
          const memory = isStillLoaded() ? bState.memory : await api.pobLoadMemory(origChar);
          const isChatCleared = Number(memory?.chatClearGen || 0) !== startSavedClearGen || (isStillLoaded() && coachChatClearGen !== startClearGen);
          const curMsgs = memory?.chatMessages || [];
          // Preserve any Local Agent pending stubs that received final answers OR revised answers IN-PLACE while Dream was running!
          const curByQid = new Map();
          for (const cm of curMsgs) {
            if (cm && cm.role === 'assistant' && cm.questionId && !cm.pendingLocalAgent) {
              curByQid.set(String(cm.questionId), cm);
            }
          }
          const upgradedOldMsgs = [];
          const upgradedQids = new Set();
          const resolvedMsgs = msgs.map((m) => {
            const qid = m?.questionId ? String(m.questionId) : '';
            if (qid && curByQid.has(qid)) {
              const finalMsg = curByQid.get(qid);
              if (m?.pendingLocalAgent || finalMsg.text !== m?.text) {
                upgradedOldMsgs.push(finalMsg);
                upgradedQids.add(qid);
                return finalMsg;
              }
            }
            return m;
          });
          // Identify newer turns strictly by membership NOT in the snapshotted message set (survives 24-msg overflow and in-place pending replacements!)
          const newerMsgs = curMsgs.filter((cm) => {
            const k = msgKeyOf(cm);
            return k && !snapKeySet.has(k);
          });
          const mergedNewer = [...newerMsgs];
          for (const up of upgradedOldMsgs) {
            if (!mergedNewer.some((m) => m && m.questionId === up.questionId)) {
              mergedNewer.unshift(up);
            }
          }
          const baseRecentSlice = clearAfter ? [] : resolvedMsgs.slice(-6);
          const recentKeepQids = new Set(baseRecentSlice.filter((m) => m?.questionId).map((m) => String(m.questionId)));
          const extraVisibleUpgraded = clearAfter
            ? []
            : upgradedOldMsgs.filter((up) => up?.questionId && !recentKeepQids.has(String(up.questionId)));
          const trimmedToArchive = clearAfter
            ? resolvedMsgs.filter((m) => !(m?.questionId && upgradedQids.has(String(m.questionId))))
            : resolvedMsgs.slice(0, Math.max(0, resolvedMsgs.length - 6)).filter((m) => !(m?.questionId && upgradedQids.has(String(m.questionId))));
          const nextChatMsgs = clearAfter
            ? mergedNewer
            : [...baseRecentSlice, ...extraVisibleUpgraded, ...newerMsgs];
          const activeFinalQidSet = new Set(
            nextChatMsgs
              .filter((m) => m && m.role === 'assistant' && m.questionId && !m.pendingLocalAgent)
              .map((m) => String(m.questionId).trim())
              .filter(Boolean)
          );
          const archivedMsgs = [...(memory?.chatArchive || []), ...trimmedToArchive].filter((m) => {
            const mq = m && m.role === 'assistant' && m.questionId ? String(m.questionId).trim() : '';
            return !(mq && activeFinalQidSet.has(mq));
          });
          const patch = {
            dreamNotes: res.dreamNotes || memory?.dreamNotes || [],
            ...(Array.isArray(res.decisions) ? { decisions: res.decisions } : {}),
            // Dream consolidation leaves coreProfile untouched. A newer local goals edit must win.
            ...(!memory?.coreProfile && intakeSavingCharacter !== origChar && res.coreProfile ? { coreProfile: res.coreProfile } : {}),
            ...(isChatCleared ? {} : {
              chatMessages: nextChatMsgs,
              chatArchive: archivedMsgs,
              dreamSnapshotKeys: [...snapKeySet],
            }),
            isDreamConsolidation: true,
            expectedMemoryUpdatedAt: startMemUpdatedAt,
          };
          if (!isStillLoaded()) {
            const saveSeq = ++memorySaveSeq;
            const saved = await api.pobSaveMemory(origChar, patch);
            if (saved && isSameCharName(bState.build?.characterName, origChar) && bState.memory) {
              adoptSavedMemory(saved, saveSeq);
              renderCoachThread();
            }
            showToast(saved ? 'Player Memory Saved!' : 'Memory Save Failed', saved
              ? `The build decisions for ${origChar} were saved with that character.`
              : `Could not write the memory of ${origChar} to disk. Its chat history was preserved.`);
            return;
          }
          const savedOk = await persistMemoryPatch(patch, origChar);
          if (!isStillLoaded()) return;
          renderCoachIntake();
          renderCoachThread();
          if (savedOk) {
            showToast('Player Memory Saved!', 'Remembered your preferences & build decisions for future chats.');
          } else {
            showToast('Memory Save Failed', 'Could not write memory to disk — your chat history was preserved.');
          }
        } else {
          showToast('Memory Save Failed', res?.error || 'Could not consolidate memory right now.');
        }
      } catch (err) {
        showToast('Memory Save Failed', `${isStillLoaded() ? '' : `${origChar}: `}${err?.message || 'Could not reach server.'}`);
      } finally {
        dreamSaveInFlight = false;
        renderGoalUpdateBanner();
      }
    }

    /** At most `max` characters of a text, taken from where most of the search words are. */
    function excerptAround(text, phrase, tokens, max = 320) {
      const full = String(text);
      if (full.length <= max) return full;
      const lower = full.toLowerCase();
      const room = max - 2;
      const phraseAt = lower.indexOf(phrase);
      let best = { start: 0, score: 0 };
      for (const token of phraseAt >= 0 ? [phrase] : tokens) {
        for (let at = lower.indexOf(token); at >= 0; at = lower.indexOf(token, at + token.length)) {
          const start = Math.min(Math.max(0, at - 60), full.length - room);
          // A word at the very end of the part would show without what is said about it.
          const part = lower.slice(start, start + room === full.length ? undefined : start + room - 120);
          const score = tokens.filter((t) => part.includes(t)).length;
          if (score > best.score) best = { start, score };
        }
      }
      const end = best.start + room;
      return `${best.start > 0 ? '…' : ''}${full.slice(best.start, end)}${end < full.length ? '…' : ''}`;
    }

    function searchLocalCoachHistory(queryStr = '') {
      const qRaw = String(queryStr || '').trim().toLowerCase();
      const tokens = qRaw.split(/\s+/).filter((t) => t.length >= 2);
      const chatPool = [
        ...(bState.memory?.chatArchive || []).map((m) => ({ role: m.role || 'chat', text: m.text || '', at: m.at || '', bucket: 'archive' })),
        ...(bState.memory?.chatMessages || []).map((m) => ({ role: m.role || 'chat', text: m.text || '', at: m.at || '', bucket: 'recent' })),
      ].filter((e) => e.text && String(e.text).trim());
      if (!tokens.length) {
        return chatPool.slice(-8).map(({ role, text, at }) => ({ role, text: String(text).slice(0, 320), at }));
      }
      const pool = [
        ...chatPool,
        ...(bState.memory?.recommendationHistory || []).map((r) => ({ role: r.kind || 'rec', text: `${r.summary || ''}${r.detail ? ` — ${r.detail}` : ''}`, at: r.at || '', bucket: 'rec' })),
        ...(bState.memory?.dreamNotes || []).map((n) => ({ role: 'memory', text: String(n || ''), at: '', bucket: 'note' })),
      ].filter((e) => e.text && String(e.text).trim());
      const scored = [];
      for (const entry of pool) {
        const tl = String(entry.text).toLowerCase();
        let score = 0;
        if (tl.includes(qRaw)) score += 4;
        for (const tok of tokens) {
          if (tl.includes(tok)) score += 1;
        }
        if (score > 0) scored.push({ ...entry, score });
      }
      scored.sort((a, b) => b.score - a.score || String(b.at || '').localeCompare(String(a.at || '')));
      return scored.slice(0, 8).map(({ role, text, at }) => ({ role, text: excerptAround(text, qRaw, tokens), at }));
    }

    function findListingItemTextById(plan, listingId) {
      const want = String(listingId || '').trim();
      if (!want || !plan?.shoppingOptions) return null;
      for (const k of ['A', 'B', 'C', 'D']) {
        const opt = plan.shoppingOptions[k];
        if (!opt || !Array.isArray(opt.items)) continue;
        for (const it of opt.items) {
          for (const l of (Array.isArray(it?.liveListings) ? it.liveListings : [])) {
            if (l?.id && (String(l.id) === want || String(l.id).startsWith(want)) && l.rawItemText) {
              return { slot: it.slot || '', itemText: l.rawItemText };
            }
          }
        }
      }
      return null;
    }

    /** The items a calculation is about, with Shopper listings replaced by their text, or the `problem` that prevents it. */
    function resolveSimItems(sr, plan) {
      const resolve = (entry) => {
        if (String(entry.itemText || '').trim()) return { slot: entry.slot || '', itemText: entry.itemText };
        const found = findListingItemTextById(plan, entry.listingId);
        return found && { slot: entry.slot || found.slot, itemText: found.itemText };
      };
      const problem = window.POE2_COACH_SIM.findSimProblem(sr);
      if (problem) return { problem };
      const items = (sr.items || []).map(resolve);
      const single = sr.itemText || sr.listingId ? resolve(sr) : { slot: sr.slot || '', itemText: '' };
      return [...items, single].includes(null)
        ? { problem: 'A Shopper listing it asks about is not on this PC any more. Run Shop & Generate Plan again, or paste the item.' }
        : { items, single };
    }

    const simSpiritShortfall = sim => [sim?.after?.spiritUnreserved, sim?.spiritDelta?.freeAfter]
      .filter(value=>Number.isFinite(value) && value<0).sort((a,b)=>a-b)[0];
    const simDefenseDropped = (sim) => {
      if (Number.isFinite(sim?.ehpDeltaPct) && sim.ehpDeltaPct<0) return true;
      const before=sim?.before?.stats || sim?.before, after=sim?.after?.stats || sim?.after;
      const fields=['armour','evasion','blockChance','physMaxHit','fireMaxHit','coldMaxHit','lightningMaxHit','chaosMaxHit'];
      const ehp = values=>[values?.totalEhp,values?.ehp].find(Number.isFinite);
      const lower=(a,b)=>Number.isFinite(a) && Number.isFinite(b) && b<a;
      return lower(ehp(before),ehp(after)) || fields.some(field=>lower(before?.[field],after?.[field]));
    };
    const hasSimProblems = (sim) => Boolean(sim?.warnings?.length || sim?.unrecognizedMods?.length ||
      sim?.lostSkills?.length || sim?.lostTriggers?.length || simSpiritShortfall(sim)!==undefined || simDefenseDropped(sim));

    function summarizeSimForReceipt(sr, res) {
      // Older workers may still return internal configuration keys.
      const playerText = text => String(text).replace(/Ignored unsupported PoB2 config key:\s*(\w+)/gi,
        (_, key) => key === 'conditionEnemyCursed' ? 'PoB2 cannot apply the cursed enemy setting here'
          : 'PoB2 cannot apply one of the requested settings here');
      if (!res?.ok) return playerText(res?.error || 'Calculation failed');
      if (res.kind === 'synergy') return res.stateRestored===true ? 'Local conditional checks completed' : 'Local conditional check did not finish';
      if (res.kind === 'history') {
        const n = Array.isArray(res.matches) ? res.matches.length : 0;
        return `Found ${n} archived match${n === 1 ? '' : 'es'} for "${sr.query || ''}"`;
      }
      if (res.kind === 'query') {
        if (res.queryType === 'skills') return `Inspected ${(res.skills || []).length} skill groups in PoB2`;
        if (res.queryType === 'gems') return `Found ${(res.results || []).length} PoB2 gems matching "${sr.query || ''}"`;
        if (res.queryType === 'nodes') return `Found ${(res.results || []).length} PoB2 tree nodes matching "${sr.query || ''}"`;
        if (res.queryType === 'uniques') return `Found ${(res.results || []).length} PoB2 uniques matching "${sr.query || ''}"`;
        return `Read live PoB2 stats (${res.stats?.primaryMetricLabel === 'Avg Hit' ? 'Average hit' : 'DPS'} ${res.stats?.combinedDps || 0}, EHP ${res.stats?.totalEhp || 0})`;
      }
      const damage = (metric, { fromZero, dpsDeltaPct }) => `${metric === 'Avg Hit' ? 'Average hit' : 'DPS'} ${fromZero ? 'from zero' : fmtDelta(dpsDeltaPct)}`;
      const per = Array.isArray(res.perSkill) && res.perSkill.length > 1
        ? ` [${res.perSkill.slice(0, 3).map((p) => `${p.skillName}: ${damage(p.metricLabel, p)}`).join(', ')}]`
        : '';
      const warn = hasSimProblems(res)
        ? ` · ⚠ ${[...(res.warnings || []).map(playerText), simDefenseDropped(res) ? 'Measured defenses went down' : '', simSpiritShortfall(res)!==undefined ? 'Unreserved Spirit drops to '+simSpiritShortfall(res) : '', res.lostSkills?.length ? 'A dependent skill stopped working' : '', res.lostTriggers?.length ? 'A trigger link stopped working' : '', unreadModsOf(res).length ? `PoB2 did not understand: ${unreadModsOf(res).join('; ')}` : ''].filter(Boolean).join(' · ')}`
        : '';
      const gain = res.perSkill?.length === 1 && res.perSkill[0].fromZero ? res.perSkill[0] : null;
      return `${damage(gain?.metricLabel || res.dpsMetricLabel, gain || res)}${per} · EHP ${fmtDelta(res.ehpDeltaPct)}${warn}`;
    }

    /** The number of the skill group a calculation is about: the one asked for, else the group with that name, a selected one first. */
    function resolveSimGroupIndex(sr, selectedGroups = []) {
      const groups = getEnabledSkillGroups();
      const name = typeof sr?.skillGroupName === 'string' ? sr.skillGroupName : '';
      const index = Number(sr?.skillGroupIndex) || 0;
      const atIndex = groups.find((sk) => Number(sk.index) === index);
      if (index && (!name || !atIndex || skillMatchesName(atIndex, name))) return index;
      const named = groups.filter((sk) => skillMatchesName(sk, name)).map((sk) => Number(sk.index)).filter((n) => n > 0);
      return named.find((n) => selectedGroups.includes(n)) || named[0] || undefined;
    }

    function resolveSimSkillTargets(sr, selectedGroups) {
      if (Array.isArray(sr?.selectedSkillGroups) && sr.selectedSkillGroups.length) return sr.selectedSkillGroups;
      const target = resolveSimGroupIndex(sr, selectedGroups) || sr?.skillGroupName;
      if (target) return [target];
      return selectedGroups.length ? selectedGroups : undefined;
    }

    /** Why an answer to Build Coach's own question does not fit the loaded build, or '' when it does. */
    function findAnswerMismatch({ forChar, forImportedAt }) {
      if (!forChar) return 'The app does not know which character Build Coach asked this about. Ask Build Coach again.';
      if (!isSameCharName(bState.build?.characterName, forChar)) return `Build Coach asked this about ${forChar}. Open that character to answer it.`;
      return forImportedAt && forImportedAt !== bState.build.importedAt
        ? 'Your build was updated after Build Coach asked this. If your answer still fits, type it and send it.'
        : '';
    }

    async function tryPlayerHabitCommand(question) {
      const op = window.POE2_COACH_HABITS?.operationFromExplicitText?.(question);
      if (!op) return null;
      if (!bState.build || bState.build.isReferenceBuild) return {ok:false, reply:'Choose your own saved character before keeping a build note.',modelLabel:'Build Coach'};
      const saved = await persistMemoryPatch({habitNoteOps:{playerText:question}});
      const reply = saved ? (op.op === 'add' ? 'Saved a kept-choice note for this character.' : 'Removed that kept-choice note from active use for this character.')
        : 'That local note was not saved. Check which character is open and try again.';
      showToast('Character memory',reply);
      return {ok:saved,reply,modelLabel:'Build Coach',localOnly:true};
    }

    function liveCoachCouncil(useCouncilOverride) {
      const useCouncilNow = useCouncilOverride===true || Boolean($('build-council-enabled-chk')?.checked);
      const settings = state.hubSettings?.modelCouncil;
      const arbSelectEl = $('build-council-arbiter-select');
      const chosen = arbSelectEl && arbSelectEl.value !== '' &&
        (useCouncilNow || state.hubSettings?.modelCouncil?.configured === true || arbSelectEl.dataset?.inlineEdited === '1');
      if (!useCouncilNow && !chosen) return {useCouncil: useCouncilNow,councilSlotCount:null,councilSlots:null};
      const councilSlotCount = Number($('build-council-count-select')?.value || settings?.slotCount || 2);
      const councilArbiterSlotIndex = Number(chosen ? arbSelectEl.value : (settings?.arbiterSlotIndex ?? 0));
      const councilSlots = typeof window.POE2_GET_ACTIVE_COUNCIL_SLOTS === 'function'
        ? window.POE2_GET_ACTIVE_COUNCIL_SLOTS()
        : (Array.isArray(settings?.slots) ? settings.slots.map(slot=>({...slot})) : null);
      return {useCouncil: useCouncilNow,councilSlotCount,councilArbiterSlotIndex,councilSlots};
    }

    function checkedCoachCouncil(override) {
      const council=liveCoachCouncil(override);
      const {useCouncil,councilSlots,councilSlotCount,councilArbiterSlotIndex}=council;
      const active = useCouncil ? councilSlots?.slice(0,councilSlotCount) : [councilSlots?.[councilArbiterSlotIndex]];
      if (state.hubSettings?.aiMode === 'api' && active?.some(slot=>slot?.provider==='ollama' && !localModelAvailable(slot.model))) {
        throw new Error((savedLocalCatalog()?.length ? 'This local chat model is unavailable.' : 'No local chat models available.')
          + ' Choose another Council model or refresh models in AI Setup.');
      }
      return council;
    }

    async function executeCoachTurn({
      question = '',
      answeringFor = null,
      useDraftAttachments = true,
      extraAttachments = [],
      screenshots = [],
      forceSmarter = false,
      useCouncilOverride = false,
      source = 'coach',
      onStatus = null,
    } = {}) {
      const q = String(question || '').trim();
      const webSearchChoice = source==='coach' && useDraftAttachments ? $('build-coach-web-once') : null;
      if (refusesOffPcData(q)) {
        if (webSearchChoice) webSearchChoice.checked=false;
        return {ok:false,localOnly:true,submitted:false,
          reply:'Kept local. Nothing was sent off your PC.',modelLabel:'Local only'};
      }
      if (!bState.build) {
        return {
          ok: false,
          needsImport: true,
          reply: 'No character sheet is imported yet! Click **↻ Update Character (PoB2)** above (or paste a Path of Building 2 code in Build Advisor) so I can analyze your exact gear, skills, and passive tree.',
          modelLabel: 'Build Coach',
        };
      }
      if (!q) return { ok: false, reply: 'Type a question first.', modelLabel: 'Build Coach' };
      if (api.pobLoadMemory && !bState.memory) {
        return { ok: false, busy: true, reply: 'Loading this character’s saved coaching goals. Please try again shortly.', modelLabel: 'Build Coach' };
      }
      if (slimModeEnabled() && !bState.engineStatus) {
        const loadSeq = savedBuildLoadSeq;
        await refreshStatus();
        if (loadSeq !== savedBuildLoadSeq || !bState.build) return { ok: false, stale: true, reply: '', modelLabel: 'Build Coach' };
      }
      if (bState.loadingChat || clearChatInFlight) {
        return { ok: false, busy: true, reply: 'Build Coach is already working on your previous question — give it a moment!', modelLabel: 'Build Coach' };
      }
      const mismatch = answeringFor && findAnswerMismatch(answeringFor);
      if (mismatch) return { ok: false, reply: mismatch, modelLabel: 'Build Coach' };
      if (['coach','ask'].includes(source) && window.POE2_COACH_HABITS?.operationFromExplicitText?.(q)) {
        // A local-only submit still consumes a one-turn choice made in this composer.
        const localSearchChoice = $('build-coach-web-once');
        if (localSearchChoice) localSearchChoice.checked=false;
        const localHabitReply = await tryPlayerHabitCommand(q);
        if (localHabitReply) return localHabitReply;
      }

      const sendBtn = $('build-ask-send-btn');
      // Pin ALL turn state synchronously BEFORE any await so mid-turn character switches never mix data!
      const turnBuild = bState.build;
      const turnChar = turnBuild.characterName;
      const turnImportedAt = turnBuild.importedAt;
      const turnLoadSeq = savedBuildLoadSeq;
      const turnClearGen = coachChatClearGen;
      const turnPersistedClearGen = Number(bState.memory?.chatClearGen || 0);
      const campCtx = detectCampaignContext();
      const measuredLiveLevel = getLiveCharLevel();
      const liveLevel = measuredLiveLevel || getBuildCharLevel() || undefined;
      const turnPlaystyle = getPlaystyleForAi();
      const turnPobLab = getCurrentLab();
      const turnDreamNotes = (bState.memory?.dreamNotes || []).slice(-16);
      const turnCharacterMemory = coachingMemoryContext();
      const turnSavedBuildNames = savedCoachNameHints(q,turnBuild);
      let savedPair = comparesTwoSaves(q,turnSavedBuildNames,turnChar) ||
        Boolean(missingSavedTarget(q,bState.status?.savedBuilds || []));
      if (answeringFor?.savedPairQuestion && !savedPair) return {ok:false,stale:true,reply:STALE_COACH_TURN};
      const turnWebSearch = webSearchChoice?.checked===true;
      const turnGoalExpected = goalMemorySnapshot();
      const turnRecHistory = (bState.memory?.recommendationHistory || []).slice(0, 8);
      const turnSelectedSkillGroups = getResolvedSelectedSkillGroups();
      const turnSelectedSkillNames = getResolvedSelectedSkillLabels();
      const turnShopperPlan = getPlanForAi();
      const turnBundleSimB = isCurrent(bState.bundleSimB) ? bState.bundleSimB : null;
      const turnBudget = getEffectiveBudget();
      const turnLeague = getCurrentLeague();
      const pobAvailable = Boolean(turnBuild.rawXml && bState.engineStatus?.available);

      // Scope attachments strictly to the composer that submitted this turn (Ask AI never steals Coach tab drafts!)
      const usesDraft = source === 'coach' && useDraftAttachments;
      const rawAttached = usesDraft
        ? [...bState.attachments, ...(Array.isArray(extraAttachments) ? extraAttachments : [])]
        : [...(Array.isArray(extraAttachments) ? extraAttachments : [])];
      const attachedNow = rawAttached.map((c) => ({
        type: c.type || 'Item',
        label: c.label || '',
        detail: isOutdatedChip(c) ? 'Calculated before the last change of build, skills, level or settings, so the old numbers are left out.' : c.detail || '',
        slot: c.slot || '',
        ...(c.socketGroupIndex ? { targetSkill: c.targetSkill, socketGroupIndex: c.socketGroupIndex } : {}),
        itemText: c.itemText ? String(c.itemText).slice(0, 3000) : '',
      }));
      const attachedLabels = attachedNow.map((a) => `${a.type}: ${a.label}`);
      const userEntry = !forceSmarter
        ? { role: 'user', text: q, attachedLabels, source, at: new Date().toISOString() }
        : null;
      const outboundHistory = sanitizeOutboundHistory([
        ...(bState.memory?.chatMessages || []),
        ...(userEntry ? [userEntry] : []),
      ].slice(-14));

      const setStatus = (msg) => {
        if (typeof onStatus === 'function') onStatus(msg);
      };

      const submittedCoachAttachments = usesDraft ? bState.attachments.map((a) => ({ ...a })) : [];
      const isTurnCharLoaded = () => savedBuildLoadSeq === turnLoadSeq && bState.build?.characterName === turnChar;
      const isTurnStale = () => !isTurnCharLoaded() || bState.build.importedAt !== turnImportedAt;
      const rollbackOptimisticCoachTurn = () => {
        if (source !== 'coach' || !isSameCharName(bState.build?.characterName, turnChar)) return;
        if (userEntry && unansweredQuestion === userEntry) {
          unansweredQuestion = null;
          renderCoachThread();
        }
        if (submittedCoachAttachments.length) {
          const existingKeys = new Set(
            bState.attachments.map((c) => `${c.type || ''}|${c.label || ''}|${c.itemText || ''}`)
          );
          const restored = [];
          for (const prev of submittedCoachAttachments) {
            const k = `${prev.type || ''}|${prev.label || ''}|${prev.itemText || ''}`;
            if (!existingKeys.has(k)) restored.push(prev);
          }
          if (restored.length) {
            bState.attachments = [...restored, ...bState.attachments];
            renderCoachChips();
          }
        }
      };

      const endStaleTurn = () => {
        rollbackOptimisticCoachTurn();
        return { ok: false, stale: true, reply: '', modelLabel: 'Build Coach' };
      };

      try {
        bState.loadingChat = true;
        if (sendBtn) sendBtn.disabled = true;

        if (source === 'coach' && userEntry) {
          if (usesDraft) bState.attachments = [];
          renderCoachChips();
          unansweredQuestion = userEntry;
          // Keep this draft out of saves, history searches and memory rollover.
          renderCoachThread({ force: true });
        }

        setStatus(forceSmarter
          ? '🧠 Escalating to deeper reasoning model with your live PoB2 math...'
          : '⚙️ Checking your local PoB2 Lab, Upgrade Shopper & memory...');

        if (turnWebSearch) webSearchChoice.checked=false;
        const council = checkedCoachCouncil(useCouncilOverride);
        const getCurrentProviderSnap = (selection=liveCoachCouncil(useCouncilOverride)) => JSON.stringify({
          settingsRevision: Number(state.hubSettings?.settingsRevision || 0),
          aiMode: state.hubSettings?.aiMode || '',
          aiProvider: state.hubSettings?.aiProvider || '',
          aiModel: state.hubSettings?.aiModel || '',
          ...selection,
        });
        const turnProviderSnap = getCurrentProviderSnap(council);

        const basePayload = {
          askedBy: state.clientConfig?.playerName || 'Exile',
          clientId: state.clientConfig?.clientId || null,
          ...(savedPair ? {} : {
            build: currentBuildPayload(turnBuild, turnPlaystyle),
            pobLab: turnPobLab ? {...turnPobLab,characterName:turnChar,importedAt:turnImportedAt} : null,
            shopperPlan: turnShopperPlan,
            bundleSimB: turnBundleSimB,
            selectedMainSkills: turnSelectedSkillNames,
            playstyle: turnPlaystyle,
            dreamNotes: turnDreamNotes,
            characterMemory: turnCharacterMemory,
            recommendationHistory: turnRecHistory,
            history: outboundHistory,
            focusTick: turnPlaystyle.focusTick,
          }),
          ...(turnSavedBuildNames.length ? {savedBuildNames:turnSavedBuildNames} : {}),
          webSearch:turnWebSearch,
          attachments: attachedNow,
          screenshots: Array.isArray(screenshots) ? screenshots.slice(0, 4) : [],
          question: q,
          pobEngineAvailable: !savedPair && pobAvailable,
          coachCapabilities: { v2Tools: true, maxSimRounds: 2 },
          budget: turnBudget,
          league: turnLeague,
          forceSmarter,
          ...council,
        };

        let res = await fetchForLoadedBuild('/api/build/chat', {
          method: 'POST',
          body: JSON.stringify(basePayload),
        });
        if (isTurnStale()) return endStaleTurn();

        const shareCodes = [];
        const allSimResults = [];
        const verifiedSims = [];
        let simRound = 0;

        let failedRound = null;
        let followupError = '';
        const simSchema = window.POE2_COACH_SIM;

        // Run up to 2 rounds of on-demand local PoB2 simulations / lookups / archive searches (up to 6 per round)!
        savedPair ||= res?.savedPairQuestion===q;
        // A pending status is not written advice to keep if the calculation fails.
        if (res?.pendingSimulation) res={...res,answer:''};
        while (!savedPair && simRound < 2 && (res?.simRequests?.length || res?.notRunSims?.length)) {
          const { run: validSims, notRun = [], dropped = [] } = simSchema.planSimPass(res.simRequests);
          const notRunSims = [...notRun, ...dropped.map(({ label, reason }) => ({ label, error: reason })), ...(res.notRunSims || [])];
          const roundStartIdx = allSimResults.length;
          if (validSims.length) setStatus(`⚙️ Running ${validSims.length} local Path of Building 2 calculation${validSims.length > 1 ? 's' : ''} (pass ${simRound + 1})...`);

          for (const sr of validSims) {
            if (isTurnStale()) return endStaleTurn();
            const kind = simSchema.normalizeKind(sr.kind);
            // Resolve before listing expansion strips per-item metadata.
            const explicitSets=[sr,...[sr.items].flat()].map(row=>row?.weaponSet).filter(value=>value!=null && value!=='');
            if (!explicitSets.every(value=>[1,2,3,'1','2','3'].includes(value) && Number(value)===Number(explicitSets[0]))) {
              const failure = { ok: false, kind, label: 'PoB2 Check', error: 'Invalid weapon set. Choose 1, 2 or 3.' };
              allSimResults.push(failure);
              verifiedSims.push({ ...failure, summary: failure.error });
              continue;
            }
            const label = String(sr.label || sr.queryType || kind || 'PoB2 Check').slice(0, 80);
            const setAware = ['item','bundle','whatif'].includes(kind) || kind==='query' && ['stats','skills'].includes(simSchema.normalizeQueryType(sr.queryType));
            const requested = setAware && explicitSets.length ? Number(explicitSets[0]) : undefined;
            const scenarioSet = requested ? { weaponSet: requested } : {};
            let simRes = null;
            const { problem, items, single } = ['history', 'query', 'synergy'].includes(kind) ? {} : resolveSimItems(sr, turnShopperPlan);
            try {
              if (problem) {
                simRes = { ok: false, kind, error: problem };
              } else if (kind === 'history') {
                const matches = searchLocalCoachHistory(sr.query || '');
                simRes = { ok: true, kind: 'history', query: String(sr.query || ''), matches };
              } else if (!pobAvailable) {
                simRes = { ok: false, kind, error: 'Local Path of Building 2 engine is not installed/available' };
              } else if (kind === 'synergy' && api.pobEngineSynergy) {
                const scan = await api.pobEngineSynergy({
                  characterName: turnChar, rawXml: turnBuild.rawXml,
                  socketGroupIndex: simSchema.normalizeGroupIndex(sr.skillGroupIndex ?? sr.socketGroupIndex) || undefined,
                  selectedSkillGroups: resolveSimSkillTargets(sr, turnSelectedSkillGroups),
                  waystoneTier: turnPlaystyle.waystoneTier, campaignAct: campCtx.actNum || undefined,
                  liveCharLevel: liveLevel, farmingGoal: turnPlaystyle.farmingGoal,
                  slimMode: slimModeEnabled(),
                });
                simRes = { ...(scan || {ok:false,error:'Synergy check unavailable'}), kind:'synergy' };
              } else if (kind === 'query' && api.pobEngineQuery) {
                const qType = simSchema.normalizeQueryType(sr.queryType);
                const isCompositeSkillLabel = (val) => typeof val === 'string' && /→|->|,/.test(val);
                const countMatchingEnabledGroups = name => window.POE2_ASK_ROUTING.skillQueryTarget(turnBuild.skills,name).count;
                // A named stats request must bypass the UI selection, including
                // when several groups share the name. Let PoB measure the exact skill.
                const statsName = qType === 'stats' && typeof sr.query === 'string' ? sr.query.trim() : '';
                const explicitName = typeof sr.exactSkill === 'string' && (qType==='stats' || !isCompositeSkillLabel(sr.exactSkill))
                  ? sr.exactSkill.trim() : '';
                const requestedName = explicitName || (qType==='stats' && typeof sr.skill==='string' && sr.skill.trim());
                const statsTarget = qType==='stats' && (requestedName || statsName) &&
                  window.POE2_ASK_ROUTING.skillQueryTarget(turnBuild.skills,requestedName || statsName);
                if (statsTarget?.disabled) throw new Error('The requested skill is disabled on this build.');
                if (statsTarget?.missing) throw new Error('The requested skill is not equipped on this build.');
                const explicitExact = statsTarget?.count ? statsTarget.selector : requestedName;
                const hasExplicitNumericGroup = (Number.isInteger(Number(sr.skillGroupIndex)) && Number(sr.skillGroupIndex) >= 1) ||
                  (Array.isArray(sr.selectedSkillGroups) && sr.selectedSkillGroups.some((g) => {
                    if (typeof g === 'number' && Number.isInteger(g) && g >= 1) return true;
                    return typeof g === 'string' && /^\d+$/.test(g.trim());
                  }));
                const singleSkillName = qType === 'skills' && !hasExplicitNumericGroup && Array.isArray(sr.selectedSkillGroups) && sr.selectedSkillGroups.length === 1 &&
                  typeof sr.selectedSkillGroups[0] === 'string' && sr.selectedSkillGroups[0].trim() && !/^\d+$/.test(sr.selectedSkillGroups[0].trim()) &&
                  !isCompositeSkillLabel(sr.selectedSkillGroups[0]) &&
                  countMatchingEnabledGroups(sr.selectedSkillGroups[0].trim()) === 1
                  ? sr.selectedSkillGroups[0].trim()
                  : '';
                const querySkillName = (() => {
                  if (qType !== 'skills' || typeof sr.query !== 'string' || hasExplicitNumericGroup) return '';
                  const qTrim = sr.query.trim();
                  if (!qTrim || isCompositeSkillLabel(qTrim) || /^\d+$/.test(qTrim)) return '';
                  return countMatchingEnabledGroups(qTrim) === 1 ? qTrim : '';
                })();
                const exactSkill = explicitExact || singleSkillName || querySkillName;
                const hasExplicitRequestTarget = (Array.isArray(sr.selectedSkillGroups) && sr.selectedSkillGroups.length > 0) ||
                  (Number.isInteger(Number(sr.skillGroupIndex)) && Number(sr.skillGroupIndex) >= 1) ||
                  Boolean(typeof sr.skillGroupName === 'string' && sr.skillGroupName.trim());
                const querySelectedGroups = hasExplicitRequestTarget
                  ? resolveSimSkillTargets(sr, [])
                  : (qType === 'skills' || (qType === 'stats' && (Boolean(explicitExact) || requested))
                    ? undefined
                    : resolveSimSkillTargets(sr, turnSelectedSkillGroups));
                const qRes = await api.pobEngineQuery({
                  ...scenarioSet,
                  characterName: turnChar,
                  rawXml: turnBuild.rawXml,
                  queryType: qType,
                  query: typeof sr.query === 'string' ? sr.query : '',
                  // The character's own passives and skills are read in full, whatever page size the AI copied from the example.
                  limit: qType === 'nodes' && sr.allocatedOnly ? 1024 : qType === 'skills' ? 30 : Number(sr.limit || 15),
                  selectedSkillGroups: querySelectedGroups,
                  ...(exactSkill ? { exactSkill } : {}),
                  supportOnly: Boolean(sr.supportOnly),
                  activeOnly: Boolean(sr.activeOnly),
                  allocatedOnly: Boolean(sr.allocatedOnly),
                  unallocatedOnly: Boolean(sr.unallocatedOnly),
                  waystoneTier: turnPlaystyle.waystoneTier,
                  campaignAct: campCtx.actNum || undefined,
                  liveCharLevel: measuredLiveLevel,
                  farmingGoal: turnPlaystyle.farmingGoal,
                });
                if (qType==='stats' && exactSkill && qRes?.ok) {
                  if (!statsTarget.matches(qRes))
                    throw new Error('Local PoB2 did not measure the requested skill.');
                }
                simRes = { ...(qRes || { ok: false, error: 'Query failed' }), kind: 'query',
                  // Only identify the turn's character. The worker's measured set must never be relabelled as the saved set.
                  ...(qType==='stats' && qRes?.ok===true ? {characterName:qRes.characterName || turnChar} : {}) };
              } else if (kind === 'bundle' && api.pobEngineSimulateBundle) {
                const bRes = await api.pobEngineSimulateBundle({
                  ...scenarioSet,
                  characterName: turnChar,
                  rawXml: turnBuild.rawXml,
                  items,
                  waystoneTier: turnPlaystyle.waystoneTier,
                  campaignAct: campCtx.actNum || undefined,
                  liveCharLevel: liveLevel,
                  farmingGoal: turnPlaystyle.farmingGoal,
                  focusTick: turnPlaystyle.focusTick,
                  selectedSkillGroups: resolveSimSkillTargets(sr, turnSelectedSkillGroups),
                });
                simRes = { ...(bRes || { ok: false, error: 'Bundle simulation failed' }), kind: 'bundle' };
              } else if (kind === 'item' && api.pobEngineSimulateItem) {
                const iRes = await api.pobEngineSimulateItem({
                  ...scenarioSet,
                  characterName: turnChar,
                  rawXml: turnBuild.rawXml,
                  slot: single.slot,
                  itemText: single.itemText,
                  waystoneTier: turnPlaystyle.waystoneTier,
                  campaignAct: campCtx.actNum || undefined,
                  liveCharLevel: liveLevel,
                  farmingGoal: turnPlaystyle.farmingGoal,
                  focusTick: turnPlaystyle.focusTick,
                  selectedSkillGroups: resolveSimSkillTargets(sr, turnSelectedSkillGroups),
                });
                simRes = { ...(iRes || { ok: false, error: 'Item simulation failed' }), kind: 'item' };
              } else if (api.pobEngineSimulateWhatIf) {
                const wRes = await api.pobEngineSimulateWhatIf({
                  ...scenarioSet,
                  characterName: turnChar,
                  rawXml: turnBuild.rawXml,
                  addNodeNames: sr.addNodeNames || [],
                  removeNodeNames: sr.removeNodeNames || [],
                  anointNotable: typeof sr.anointNotable === 'string' ? sr.anointNotable : '',
                  addSupportName: typeof sr.addSupportName === 'string' ? sr.addSupportName : '',
                  removeSupportName: typeof sr.removeSupportName === 'string' ? sr.removeSupportName : '',
                  gemChanges: sr.gemChanges || undefined,
                  configOverrides: sr.configOverrides && typeof sr.configOverrides === 'object' && !Array.isArray(sr.configOverrides) ? sr.configOverrides : undefined,
                  slot: single.slot,
                  itemText: single.itemText,
                  items,
                  skillGroupIndex: resolveSimGroupIndex(sr, turnSelectedSkillGroups),
                  skillGroupName: typeof sr.skillGroupName === 'string' ? sr.skillGroupName : undefined,
                  selectedSkillGroups: resolveSimSkillTargets(sr, turnSelectedSkillGroups),
                  exportCode: Boolean(sr.exportCode),
                  waystoneTier: turnPlaystyle.waystoneTier,
                  campaignAct: campCtx.actNum || undefined,
                  liveCharLevel: liveLevel,
                  farmingGoal: turnPlaystyle.farmingGoal,
                  focusTick: turnPlaystyle.focusTick,
                });
                simRes = { ...(wRes || { ok: false, error: 'What-if simulation failed' }), kind: 'whatif' };
              } else {
                simRes = { ok: false, kind, error: 'PoB2 engine method unavailable' };
              }
            } catch (simErr) {
              simRes = { ok: false, kind, error: simErr?.message || 'Simulation error' };
            }

            if (simRes?.cancelled) {
              rollbackOptimisticCoachTurn();
              return { ok: false, cancelled: true, reply: 'Build Coach calculation was cancelled.', modelLabel: 'Build Coach' };
            }

            // Never let a fallback measurement reach a receipt, share code or follow-up.
            if (requested && simRes?.ok) {
              const skills = kind==='query' && Array.isArray(simRes.skills) ? simRes.skills : [];
              const tags = [simRes.measuredWeaponSet, simRes.weaponSet, simRes.after?.weaponSet, simRes.stats?.weaponSet,
                simRes.stats?.measuredWeaponSet, ...skills.flatMap(row=>[row?.weaponSet,row?.measuredWeaponSet])]
                .filter(value => value != null).map(value => ['1','2','3'].includes(value) ? Number(value) : value);
              const baseline = simRes.before?.weaponSet;
              const measured = tags.find(value => value !== requested) ?? tags[0];
              if (simRes.weaponSetApplied === false || measured !== requested ||
                  (simRes.requestedWeaponSet != null && Number(simRes.requestedWeaponSet)!==requested) ||
                  (baseline != null && Number(baseline) !== requested)) {
                simRes = { kind, ok: false, requestedWeaponSet: requested, measuredWeaponSet: measured,
                  weaponSetApplied: false, error: 'Weapon set mismatch: requested Set ' + requested +
                    (measured === requested ? ', request was not applied' : ', measured ' + ([1,2,3].includes(measured) ? 'Set ' + measured : 'set unknown')) };
              } else {
                simRes.requestedWeaponSet = requested;
                simRes.measuredWeaponSet = measured;
              }
            }

            if (simRes?.ok && simRes.pobShareCode) {
              const isNameTaken = shareCodes.some((c) => c.label === label);
              shareCodes.push({ label: isNameTaken ? `${label} (${shareCodes.length + 1})` : label, code: simRes.pobShareCode });
            }
            const safeSim = { ...(simRes || {}), label, kind,
              ...(kind==='query' && simRes?.ok===false ? {queryType:simSchema.normalizeQueryType(sr.queryType)} : {}) };
            if (safeSim.pobShareCode) {
              safeSim.hasShareCode = true;
              delete safeSim.pobShareCode;
            }
            allSimResults.push(safeSim);
            verifiedSims.push({
              label,
              kind,
              ok: Boolean(safeSim.ok),
              ...(hasSimProblems(safeSim) ? { hasProblems: true } : {}),
              summary: summarizeSimForReceipt(sr, safeSim),
            });
          }
          for (const { label, error } of notRunSims) {
            allSimResults.push({ ok: false, label, kind: 'whatif', error, notRun: true });
            verifiedSims.push({ label, kind: 'whatif', ok: false, summary: error });
          }

          if (isTurnStale()) return endStaleTurn();
          if (getCurrentProviderSnap() !== turnProviderSnap) {
            rollbackOptimisticCoachTurn();
            return {
              ok: false,
              error: 'AI provider settings changed mid-turn; simulation follow-up was cancelled so screenshots are never sent to a different provider.',
              reply: 'AI provider settings changed mid-turn; simulation follow-up was cancelled.',
              modelLabel: res?.modelLabel || 'Build Coach',
            };
          }
          // Do NOT trigger a metered AI follow-up round if every local simulation in this pass failed!
          const roundResults = allSimResults.slice(roundStartIdx);
          if (!roundResults.some((r) => r && r.ok)) {
            failedRound = roundResults;
            break;
          }
          simRound += 1;
          setStatus('🧠 Synthesizing answer with your verified local PoB2 numbers...');
          const previous = res;
          try {
            let next = await fetchForLoadedBuild('/api/build/chat', {
              method: 'POST',
              body: JSON.stringify({
                ...basePayload,
                screenshots: Array.isArray(basePayload.screenshots) ? basePayload.screenshots : [],
                simulationResults: allSimResults,
                simRound,
                isSimFollowup: true,
                simFollowupToken: previous.simFollowupToken || '',
              }),
            });
            if (next?.pendingSimulation) next={...next,answer:''};
            const nextHasAnswer=typeof next?.answer==='string' && Boolean(next.answer.trim());
            const clarification=Array.isArray(next?.clarifyingQuestions) && next.clarifyingQuestions.length>0;
            if (next?.ok===false || !next || !nextHasAnswer && !clarification &&
                !next.simRequests?.length && !next.notRunSims?.length) {
              // Do not treat an empty or failed reply as a newer verification.
              const failure=Object.assign(new Error(typeof next?.error==='string'?next.error:'the AI did not finish the follow-up'),
                {code:next?.code,status:next?.status});
              throw failure;
            }
            res=!nextHasAnswer && (next.simRequests?.length || next.notRunSims?.length) && String(previous.answer || '').trim()
              ? fallbackCoachResponse(previous,next) : next;
          } catch (err) {
            const isCancelled = err?.name === 'AbortError' || err?.status === 409 || err?.code === 'PROVIDER_CHANGED';
            if (isCancelled || !String(previous.answer || '').trim()) throw err;
            res=fallbackCoachResponse(previous,previous);
            followupError = coachFollowupFailureMessage(err);
          }
          if (isTurnStale()) return endStaleTurn();
          if (followupError) break;
        }
        for (const note of Array.isArray(res?.simulationNotes) ? res.simulationNotes : []) {
          verifiedSims.push({ label: 'Note', kind: 'note', ok: false, summary: String(note) });
        }

        const failedChecksText = failedRound
          ? (failedRound.map((r) => `${r.label}: ${r.error || 'failed'}`).join('; ') || 'the AI asked for a check this app cannot run')
          : '';
        const hasClarifyingQuestion = Array.isArray(res?.clarifyingQuestions) && res.clarifyingQuestions.length > 0;
        if (!String(res?.answer || '').trim() && !hasClarifyingQuestion) {
          rollbackOptimisticCoachTurn();
          const emptyReason = failedChecksText
            ? `Build Coach could not answer: its local Path of Building 2 checks failed (${failedChecksText}). Your question was kept so you can try again.`
            : 'Build Coach sent back an empty answer. Your question was kept so you can try again.';
          return { ok: false, error: emptyReason, reply: emptyReason, modelLabel: res?.modelLabel || 'Build Coach' };
        }

        // The explicit goal patch is validated by the shared local memory engine. Legacy
        // preference hints cannot change the core profile or silently replace an explicit pivot.
        const coreProfilePatch = res?.coreProfilePatch && typeof res.coreProfilePatch === 'object' && !Array.isArray(res.coreProfilePatch) && Object.keys(res.coreProfilePatch).length
          ? res.coreProfilePatch : null;
        const legacyPlaystylePatch = {};
        if (res?.playstylePatch && typeof res.playstylePatch === 'object' && !Array.isArray(res.playstylePatch)) {
          if (!coreProfilePatch && ['balanced', 'mapping', 'bossing'].includes(res.playstylePatch.farmingGoal)) legacyPlaystylePatch.farmingGoal = res.playstylePatch.farmingGoal;
          if (!coreProfilePatch && ['chill', 'medium', 'combo'].includes(res.playstylePatch.buttonComfort)) legacyPlaystylePatch.buttonComfort = res.playstylePatch.buttonComfort;
          if (typeof res.playstylePatch.deathPattern === 'string' && res.playstylePatch.deathPattern.trim()) {
            legacyPlaystylePatch.deathPattern = res.playstylePatch.deathPattern.trim().slice(0, 120);
          }
        }

        const councilNotes = [];
        if (followupError) {
          councilNotes.push(`> ⚠ **Written before the calculations:** The AI could not go on after Path of Building 2 had finished (${followupError}). The calculated numbers are listed below the answer.`);
        }
        if (failedChecksText) {
          councilNotes.push(`> ⚠ **Not verified in Path of Building 2:** ${failedChecksText}`);
        }
        if (typeof res.arbiterFallbackNotice === 'string' && res.arbiterFallbackNotice.trim()) {
          councilNotes.push(`> ⚠ **Council Notice:** ${res.arbiterFallbackNotice.trim()}`);
        } else if (Array.isArray(res.skippedSlots) && res.skippedSlots.length) {
          const skipList = res.skippedSlots.map((st) => `${st.label || 'Slot'} (${st.reason || 'skipped'})`).join('; ');
          councilNotes.push(`> ⚠ **Skipped Council slots:** ${skipList}`);
        }
        if (Array.isArray(res.failedStages) && res.failedStages.length) {
          const failedList = res.failedStages.map((st) => `${st.label || 'Slot'}: ${st.error || 'failed'}`).join('; ');
          councilNotes.push(`> ⚠ **Some Council slots failed:** ${failedList}`);
        }
        if (res.truncated) {
          councilNotes.push(`> ⚠ **Response truncated** (${res.stopReason || 'max token limit reached'}) — ask Build Coach to continue if part of the answer was cut off.`);
        }
        const {coachBugBundle,verificationWarnings,verificationPreview}=coachVerificationEvidence(res);
        const replyText = String(res.answer || '').trim() || (hasClarifyingQuestion && verificationWarnings.length ? verificationPreview : '');
        const finalAnswerText = councilNotes.length
          ? `${councilNotes.join('\n')}\n\n${replyText}`
          : replyText;

        const pendingQid = res.pendingQuestionId ? String(res.pendingQuestionId).trim() : '';
        const measuredGoalLevel=res.measuredCoachCharacterLevel;
        const goalLevel=Number.isSafeInteger(measuredGoalLevel) && measuredGoalLevel>=1 && measuredGoalLevel<=100
          ? measuredGoalLevel : res.staleCharacterGoal?.level;
        pendingStaleGoal=Number.isSafeInteger(goalLevel) ? {code:'STALE_CHARACTER_GOAL',
          level:goalLevel,currentGoal:res.staleCharacterGoal?.currentGoal ?? turnGoalExpected.coreProfile?.targetContent,
          forChar:turnChar,forImportedAt:turnImportedAt} : null;
        renderStaleCoachGoal();
        // All failed checks deliberately do not trigger a paid follow-up. Still retain
        // their allowlisted status in the local report, never their error text or labels.
        if (coachBugBundle && failedRound) {
          const unavailable=failedRound.flatMap(row=>{
            const tool=row.kind==='query' && row.ok===false && row.notRun!==true
              ? ({skills:'get_skills_and_spirit',stats:'get_character_stats',gems:'run_pob_query'})[row.queryType] : '';
            return typeof tool==='string' && tool ? [{tool,status:'unavailable'}] : [];
          });
          coachBugBundle.lookups=[...new Map([...unavailable,...coachBugBundle.lookups].map(row=>
            [row.tool+':'+row.status,row])).values()].slice(0,12);
        }
        const assistantEntry = {
          role: 'assistant',
          text: finalAnswerText,
          ...(savedPair ? {coachQuestion:q,savedPairQuestion:q,savedPairNames:turnSavedBuildNames} : {}),
          edition: res.edition || '',
          modelLabel: res.actualModelLabel || res.modelLabel || 'Build Coach',
          ...(!pendingQid && ['solo','solo_auto_council_off','solo_council_fallback','council'].includes(res.actualExecutionMode)
            ? {actualExecutionMode:res.actualExecutionMode,nuanceDetected:res.nuanceDetected===true,
              councilRan:res.actualExecutionMode==='council' && (res.councilRan===true || res.councilUsed===true),
              ...(res.actualExecutionMode==='solo_auto_council_off' && res.nuanceDetected===true && q.length<=16000 ? {coachQuestion:q} : {})} : {}),
          ...(coachBugBundle ? {coachBugBundle} : {}),
          ...(verificationWarnings.length ? {verificationWarnings,verificationPreview} : {}),
          ...(pendingQid ? { questionId: pendingQid, pendingLocalAgent: true } : {}),
          ...(res.truncated ? { truncated: true, stopReason: res.stopReason || 'max_tokens' } : {}),
          arbiterFallbackNotice: res.arbiterFallbackNotice || '',
          failedStages: Array.isArray(res.failedStages) ? res.failedStages : [],
          answerId: res.answerId || null,
          canRetrySmarter: Boolean(res.canRetrySmarter),
          smarterRetryLabel: res.smarterRetryLabel || 'Smarter AI',
          clarifyingQuestions: res.clarifyingQuestions || [],
          pobShareCode: shareCodes.at(-1)?.code || '',
          pobShareCodes: shareCodes,
          verifiedSims,
          recommendedMainSkills: res.recommendedMainSkills || null,
          forChar: turnChar,
          forImportedAt: turnImportedAt,
          feedbackFiled: res.feedbackFiled || null,
          appFeedback: res.appFeedback || null,
          searchEntryPoint: res.searchEntryPoint || null,
          sources: res.sources || [],
          source,
          at: new Date().toISOString(),
        };

        function latestTurnHistoryPatch() {
          // Re-read fresh history before each commit so Clear Chat, rollover, or a fast SSE Local Agent reply stays intact!
          const freshMsgs = [...(bState.memory?.chatMessages || [])];
          const deliveredIds = new Set(Array.isArray(bState.memory?.deliveredAgentQuestionIds) ? bState.memory.deliveredAgentQuestionIds.map((x) => String(x || '').trim()) : []);
          const finalAlreadyArrived = Boolean(
            pendingQid && (
              deliveredIds.has(pendingQid) ||
              freshMsgs.some((m) => m && m.role === 'assistant' && !m.pendingLocalAgent && String(m.questionId || '').trim() === pendingQid)
            )
          );
          if (coachChatClearGen === turnClearGen) {
            if (userEntry && !freshMsgs.some((m) => m.role === 'user' && m.at === userEntry.at && m.text === userEntry.text)) freshMsgs.push(userEntry);
            if (!finalAlreadyArrived && !freshMsgs.some((m) => m.role === 'assistant' && ((pendingQid && String(m.questionId || '').trim() === pendingQid) || (m.at === assistantEntry.at && m.text === assistantEntry.text)))) {
              freshMsgs.push(assistantEntry);
            }
          }
          const localFeedbackLog = [...(bState.memory?.localFeedbackLog || [])];
          if (res?.edition === 'public' && res?.appFeedback?.title && !res?.feedbackFiled) {
            localFeedbackLog.push({ ...res.appFeedback, at: assistantEntry.at });
          }
          return { chatMessages: freshMsgs, localFeedbackLog };
        }

        const mayApply = !savedPair && coachChatClearGen === turnClearGen;
        const pendingGoalUpdate = mayApply && coreProfilePatch
          ? { goalUpdate: { coreProfilePatch, expected: turnGoalExpected, source: 'coach' } } : {};
        const legacyStillCurrent = JSON.stringify(bState.memory?.playstyle || {}) === JSON.stringify(turnGoalExpected.playstyle);
        const deathPatternPatch = mayApply && legacyPlaystylePatch.deathPattern &&
          bState.memory?.playstyle?.deathPattern === turnGoalExpected.playstyle?.deathPattern
          ? { deathPattern: legacyPlaystylePatch.deathPattern }
          : null;
        unansweredQuestion = null;
        const saved = await persistMemoryPatch({
          ...latestTurnHistoryPatch(),
          expectedChatClearGen: turnPersistedClearGen,
          ...(mayApply && legacyStillCurrent && Object.keys(legacyPlaystylePatch).length
            ? { playstyle: legacyPlaystylePatch }
            : (deathPatternPatch ? { playstyle: deathPatternPatch } : {})),
          ...pendingGoalUpdate,
        }, turnChar);

        if (!isTurnCharLoaded()) return { ok: false, stale: true, reply: '', modelLabel: res.modelLabel || 'Build Coach' };

        let isChatSaved = Boolean(saved);
        let goalApplied = false;
        if (pendingGoalUpdate.goalUpdate) {
          if (saved?.goalChange?.applied) {
            goalApplied = true;
            goalUndo = { character: turnChar, loadSeq: turnLoadSeq, change: saved.goalChange };
            syncSavedGoalControls();
          } else {
            // A rejected compare-and-save leaves the disk unchanged. Keep the answer, using
            // the latest memory returned by the bridge, without replaying the rejected goal patch.
            const keepDeathPattern = deathPatternPatch && saved?.goalChange?.reason === 'unchanged'
              ? { playstyle: deathPatternPatch }
              : {};
            const answerSaved = await persistMemoryPatch({ ...latestTurnHistoryPatch(), ...keepDeathPattern }, turnChar);
            if (!isTurnCharLoaded()) return { ok: false, stale: true, reply: '', modelLabel: res.modelLabel || 'Build Coach' };
            isChatSaved = Boolean(answerSaved);
            if (keepDeathPattern.playstyle && answerSaved) syncSavedGoalControls();
            if (saved?.goalChange?.reason === 'stale') {
              syncSavedGoalControls();
              showToast('Goals Already Changed', answerSaved ? 'Your newer saved goals were preserved. Build Coach’s answer was saved to your chat.' : 'Your newer saved goals were preserved. The answer could not be saved to disk.');
            } else if (saved?.goalChange?.reason !== 'unchanged') {
              showToast('Character Goals Not Confirmed', 'Could not confirm that Build Coach’s proposed change was saved.');
            }
          }
        } else if (saved && mayApply && (legacyStillCurrent && Object.keys(legacyPlaystylePatch).length || deathPatternPatch)) {
          syncSavedGoalControls();
        }
        if (!isChatSaved) {
          const unsaved = latestTurnHistoryPatch();
          const earlier = bState.unsavedChats.get(turnChar) || [];
          bState.memory = { ...bState.memory, ...unsaved };
          bState.unsavedChats.set(turnChar, [...earlier, ...[userEntry, assistantEntry].filter((msg) => unsaved.chatMessages.includes(msg))]);
          showToast('Answer Not Saved Yet', 'Build Coach answered, but the app could not save the chat to disk. Check your free disk space. The app tries again with your next question or change.');
        }
        renderCoachIntake();

        if (!savedPair && res.recommendationSummary && res.recommendationBlocked!==true && !verificationWarnings.length) {
          await addRecommendationHistory({
            kind: res.escalated ? 'Coach (Deep)' : 'Coach',
            summary: res.recommendationSummary,
            detail: q.slice(0, 140),
          });
        }

        if (!isTurnCharLoaded()) return { ok: false, stale: true, reply: '', modelLabel: res.modelLabel || 'Build Coach' };

        renderCoachThread();

        const clarifyingReplyFallback = Array.isArray(assistantEntry.clarifyingQuestions) && assistantEntry.clarifyingQuestions.length
          ? assistantEntry.clarifyingQuestions.map((cq) => {
              const choices = Array.isArray(cq.quickReplies) && cq.quickReplies.length ? cq.quickReplies : (Array.isArray(cq.options) ? cq.options : []);
              return `**Quick question:** ${cq.question}${choices.length ? `\n- ${choices.join('\n- ')}` : ''}`;
            }).join('\n\n')
          : '';
        return {
          ok: true,
          edition: assistantEntry.edition,
          answerId: assistantEntry.answerId,
          reply: assistantEntry.text || clarifyingReplyFallback || 'No response from Build Coach.',
          modelLabel: assistantEntry.modelLabel,
          clarifyingQuestions: assistantEntry.clarifyingQuestions,
          verifiedSims,
          pobShareCode: assistantEntry.pobShareCode,
          pobShareCodes: shareCodes,
          recommendedMainSkills: assistantEntry.recommendedMainSkills,
          forChar: turnChar,
          forImportedAt: turnImportedAt,
          feedbackFiled: assistantEntry.feedbackFiled,
          appFeedback: assistantEntry.appFeedback,
          searchEntryPoint: assistantEntry.searchEntryPoint,
          sources: assistantEntry.sources,
          recommendationSummary: res.recommendationSummary || '',
          verificationWarnings,
          verificationPreview,
          coachBugBundle:assistantEntry.coachBugBundle,
          actualExecutionMode:assistantEntry.actualExecutionMode,
          nuanceDetected:assistantEntry.nuanceDetected,
          councilRan:assistantEntry.councilRan,
          coachQuestion:assistantEntry.coachQuestion,
          shouldAutoDream: !savedPair && !goalApplied && (bState.memory?.chatMessages || []).length >= 16,
        };
      } catch (err) {
        if (err?.name === 'AbortError') return endStaleTurn();
        rollbackOptimisticCoachTurn();
        if (err?.status === 409 || err?.code === 'PROVIDER_CHANGED') {
          return {
            ok: false,
            error: err.message || 'AI provider settings changed mid-turn; request was cancelled.',
            reply: err.message || 'AI provider settings changed mid-turn; request was cancelled.',
            modelLabel: 'Build Coach',
          };
        }
        throw err;
      } finally {
        unansweredQuestion = null;
        bState.loadingChat = false;
        if (sendBtn) sendBtn.disabled = false;
      }
    }

    const STALE_COACH_TURN = 'Your character or build changed while Build Coach was working. Ask again for the build that is open now.';

    // A `question` from a button leaves the draft and its attachments alone.
    async function handleBuildCoachSend({ question = '', forceSmarter = false, answeringFor = null, useCouncilOverride = false } = {}) {
      const input = question ? null : $('build-ask-input');
      const q = question || input?.value.trim() || '';
      if (!bState.build || !q || bState.loadingChat) return;
      const traceEl = $('build-coach-live-trace');
      const looksLikeItemCompare = /\b(is this|better than what i|worth (swapping|equipping|buying)|upgrade over my|compare this)\b/i.test(q);
      const hasPastedStats = /Rarity:|Item Class:|--------/i.test(q);
      if (input && looksLikeItemCompare && bState.attachments.length === 0 && !hasPastedStats && traceEl) {
        showToast('No Item Attached', 'Copy an item in the game and click Attach Copied Item for a PoB2 comparison.');
        traceEl.innerHTML = '💡 Tip: No item is attached to this question yet — press <strong>Ctrl+C</strong> on an item in PoE 2, click <strong>📎 Attach Copied Item</strong> above, and ask again for exact PoB2 math!';
        traceEl.classList.remove('hidden');
      }
      if (input) input.value = '';
      if (traceEl) traceEl.classList.remove('hidden');
      try {
        const result = await executeCoachTurn({
          question: q,
          answeringFor,
          forceSmarter,
          useCouncilOverride,
          useDraftAttachments: Boolean(input),
          source: 'coach',
          onStatus: (txt) => {
            if (traceEl) {
              traceEl.textContent = txt;
              traceEl.classList.remove('hidden');
            }
          },
        });
        if (result?.ok) {
          if (traceEl) traceEl.classList.add('hidden');
          if (result.shouldAutoDream) {
            runDreamConsolidation({ clearAfter: false }).catch(() => {});
          }
          window.POE2_NOTIFY_AI_READY?.({
            badge: '⚔️ Build Coach Replied',
            meta: result.modelLabel || 'Build Coach',
            preview: result.verificationPreview || result.recommendationSummary || result.reply || '',
            targetTab: 'build',
            targetSubTab: 'coach',
          });
        } else if (result && result.ok === false && !result.stale) {
          const reason = result.error || result.reply || 'Build Coach turn was cancelled.';
          if (traceEl) {
            traceEl.textContent = result.localOnly ? reason : `⚠ ${reason}`;
            traceEl.classList.remove('hidden');
          }
          if (input && !input.value.trim()) input.value = q;
          showToast(result.localOnly ? 'Kept local' : result.cancelled ? 'Build Coach Cancelled' : 'Build Coach Could Not Answer', reason);
        } else {
          if (traceEl) traceEl.classList.add('hidden');
          if (input && !input.value.trim()) input.value = q;
          showToast('Build Coach Answer Not Used', STALE_COACH_TURN);
        }
      } catch (err) {
        if (input && !input.value.trim()) input.value = q;
        if (traceEl) {
          traceEl.textContent = `⚠ ${err.message}`;
          traceEl.classList.remove('hidden');
        }
      }
    }

    // A pasted code of another character than the active one: { code, importedName, importedText, activeName }.
    let pendingPasteIdentity = null;
    let pasteImportSeq = 0;

    function setPasteIdentityQuestion(question) {
      pendingPasteIdentity = question;
      const box = $('build-paste-identity');
      if (!box) return;
      box.classList.toggle('hidden', !question);
      if (!question) {
        box.innerHTML = '';
        return;
      }
      const { importedName, importedText, activeName } = question;
      box.innerHTML = `
        <div><strong>This code is for ${esc(importedText)}, but your active character is ${esc(activeName)}.</strong> Nothing has been saved yet. Where should it go?</div>
        <div class="form-actions">
          <button id="build-paste-as-import-btn" type="button" class="btn btn-primary btn-sm">Save as ${esc(importedName)}</button>
          <button id="build-paste-as-active-btn" type="button" class="btn btn-secondary btn-sm">Import into ${esc(activeName)}</button>
          <button id="build-paste-identity-cancel-btn" type="button" class="btn btn-secondary btn-sm">Cancel</button>
        </div>
      `;
      $('build-paste-as-import-btn')?.addEventListener('click', () => importPastedCode('import-name'));
      $('build-paste-as-active-btn')?.addEventListener('click', () => importPastedCode('active-character'));
      $('build-paste-identity-cancel-btn')?.addEventListener('click', () => {
        setPasteIdentityQuestion(null);
        $('build-pob-progress').textContent = 'Import cancelled. Nothing was changed.';
        $('build-pob-progress').classList.remove('hidden');
      });
    }

    async function importPastedCode(identityChoice = '') {
      const input = $('build-paste-input');
      const code = identityChoice ? pendingPasteIdentity?.code : input.value.trim();
      if (!code) return;
      setPasteIdentityQuestion(null);
      const myImport = ++pasteImportSeq;
      const mySession = ++importSessionGen;
      const activeName = getActiveCharHint();
      const st = $('build-pob-progress');
      // A newer import or another active character takes over; the newest paste is the one to explain why.
      const tookOver = (explanation) => {
        if (mySession === importSessionGen) return false;
        if (myImport === pasteImportSeq && getActiveCharHint().toLowerCase() !== activeName.toLowerCase()) st.textContent = explanation;
        return true;
      };
      st.textContent = 'Decoding Path of Building 2 code...';
      st.classList.remove('hidden');
      try {
        const res = await api.pobParseCode({
          code,
          characterName: activeName,
          identityChoice,
          focusTick: getEffectiveFocusTick(),
          budget: getEffectiveBudget(),
          league: getCurrentLeague(),
        });
        if (tookOver('Your active character changed while this code was being read, so nothing was imported.')) return;
        if (res?.needsIdentityConfirmation) {
          if (input.value.trim() !== code) {
            st.textContent = 'You changed the code while it was being read, so nothing was imported. Click Import Build Code to read the new one.';
            return;
          }
          st.classList.add('hidden');
          setPasteIdentityQuestion({ code, importedName: res.importedCharacterName, importedText: res.importedCharacterText, activeName: res.activeCharacterName });
          return;
        }
        if (!res?.ok || !res.build) {
          st.textContent = res?.error || 'Could not decode that PoB2 code.';
          return;
        }
        // Tag manual Paste Code imports as 'pob2-paste' and persist so pasted guide builds NEVER auto-sync onto the player's own Permanent Buffs checklist!
        const build = { ...res.build, source: 'pob2-paste', importSource: 'pob2-paste' };
        const loadedCopy = isSameCharName(bState.build?.characterName, build.characterName) ? bState.build : null;
        const saved = await api.pobSaveBuild({
          ...build,
          // The character keeps the guide on its own saved build, whichever build is on screen now.
          _preserveDiskTargetIfUnchanged: true,
          ...(loadedCopy?.saveRev !== undefined ? { _expectedSaveRev: loadedCopy.saveRev } : {}),
        });
        const didSave = saved?.ok !== false;
        if (tookOver(didSave
          ? `Saved the code as ${build.characterName}. Your active character changed meanwhile, so it was not opened.`
          : 'Your active character changed while this code was being saved, so nothing was imported.')) return;
        if (saved?.stale && saved.currentBuild) {
          if (loadedCopy) adoptNewerSavedCopy(saved);
          st.textContent = `The saved build of ${build.characterName} was changed by something else during this import, so it was not replaced. Click Import Build Code again to replace it.`;
          return;
        }
        if (!didSave) {
          st.textContent = saved.error || 'Could not save imported PoB2 build.';
          return;
        }
        if (input.value.trim() === code) {
          input.value = '';
          $('build-paste-box').classList.add('hidden');
        }
        const importedBuild = saved?.build || build;
        const confirmedName = getConfirmedCharName();
        if (confirmedName && !isSameCharName(importedBuild.characterName, confirmedName)) {
          st.textContent = `✅ Saved ${importedBuild.characterName}. Your active character is still ${confirmedName}.`;
          showToast('Build Saved for Another Character', `Saved ${importedBuild.characterName} without replacing your active character (${confirmedName}).`);
          return;
        }
        if (!(await adoptImportedBuild(importedBuild, saved?.analysis || res.analysis))) {
          if (mySession === importSessionGen) st.textContent = '';
          return;
        }
        st.textContent = `✅ Loaded ${importedBuild.characterName}! ${hasSelectedMainSkills() ? getLabStartHint('Running local PoB2 Lab...') : 'Select your Main Damage Skill(s) on the left panel to begin!'}`;
        const notice = st.textContent;
        setTimeout(() => { if (st.textContent === notice && mySession === importSessionGen) st.textContent = ''; }, 6000);
        runLocalPobLab({ forceRefreshAnoints: false, isAuto: true });
      } catch (err) {
        if (mySession === importSessionGen) st.textContent = `Could not import that PoB2 code: ${err.message}`;
      }
    }

    let characterRefreshPending = false;
    async function updateCharacterSheet(button) {
      if (characterRefreshPending || (typeof button?.getAttribute === 'function' && button.getAttribute('aria-busy') === 'true')) return;
      const owner = bState.build;
      const originalLabel = button?.textContent;
      const service = window.poe2PobImport;
      const activeName = getActiveCharHint();
      const guidedRefresh = !service && typeof api.pobSmartAction === 'function' ? () => api.pobSmartAction(activeName) : null;
      const fallback = () => {
        $('build-paste-box')?.classList.remove('hidden');
        $('build-paste-input')?.focus();
        showToast('Update Character Sheet', 'Import a new Path of Building 2 export to update this character.');
      };
      characterRefreshPending = true;
      button?.setAttribute?.('aria-busy', 'true');
      const onStatus = message => {
        const status = $('build-pob-progress');
        if (status) { status.textContent = message; status.classList.remove('hidden'); }
        if (button) button.textContent = message;
        else if (!/^Could not/i.test(message)) showToast('Update Character Sheet', message);
      };
      try {
        if (!window.POE2_CHARACTER_REFRESH) return guidedRefresh ? await guidedRefresh() : fallback();
        return await window.POE2_CHARACTER_REFRESH.refreshCharacterSheet({
          build: owner, getStatus: service?.getStatus, refresh: service?.importLiveCharacter, guidedRefresh,
          fallback, onStatus, onError: message=>showToast('Update Character Sheet',message),
          current: () => bState.build?.characterName === owner?.characterName &&
            bState.build?.memoryId === owner?.memoryId && activeName === getActiveCharHint(),
        });
      } catch {
        showToast('Update Character Sheet','Could not start the guided Path of Building 2 update. Try again or paste a build export.');
        return {ok:false};
      } finally {
        characterRefreshPending = false;
        if (button) { button.removeAttribute?.('aria-busy'); button.textContent = originalLabel; }
      }
    }

    function wireEvents() {
      document.querySelectorAll('.build-subtab-btn').forEach((btn) => {
        btn.addEventListener('click', () => switchSubTab(btn.dataset.bsub));
      });

      api.onZoneChanged?.(({ inSafeZone }) => { isLastZoneSafe = inSafeZone ?? null; });

      $('build-smart-pob-btn')?.addEventListener('click', async event => {
        const button=event?.currentTarget || $('build-smart-pob-btn');
        if (bState.status == null) await refreshStatus();
        await updateCharacterSheet(button);
      });

      $('build-paste-toggle-btn')?.addEventListener('click', () => {
        $('build-paste-box')?.classList.toggle('hidden');
      });

      $('build-paste-import-btn')?.addEventListener('click', () => importPastedCode());
      $('build-paste-input')?.addEventListener('input', () => {
        if (pendingPasteIdentity && $('build-paste-input').value.trim() !== pendingPasteIdentity.code) setPasteIdentityQuestion(null);
      });
      $('build-open-saved-btn')?.addEventListener('click', () => loadSavedBuildIfAny({ byHand: true }));
      $('build-cancel-plan-btn')?.addEventListener('click', handleCancelShopper);

      $('build-target-save-btn')?.addEventListener('click', handleSaveTargetBuild);
      $('build-target-clear-btn')?.addEventListener('click', async () => {
        if ($('build-target-input')) $('build-target-input').value = '';
        await handleSaveTargetBuild();
      });

      $('build-quick-slot-toggle-btn')?.addEventListener('click', () => {
        $('build-quick-swap-box')?.classList.toggle('hidden');
      });

      $('build-autoclose-pob-chk')?.addEventListener('change', async (e) => {
        const checked = Boolean(e.target.checked);
        if ($('set-autoclose-pob')) $('set-autoclose-pob').checked = checked;
        if (api.saveClientConfig) {
          state.clientConfig = await api.saveClientConfig({ autoClosePobAfterImport: checked }).catch(() => state.clientConfig);
        }
      });

      // The open build changed while a quick update was being saved. The save itself may still have gone through.
      const reportLateQuickUpdate = (saved, what, characterName) => {
        if (saved?.ok === true) showToast('Quick Update Saved', `${what} was saved to the build of ${characterName || 'your character'}.`);
        else showToast('Quick Update Cancelled', 'Active build changed while saving — no other character was overwritten.');
      };

      // The second click of a double click would report the first one's save as a build change.
      const onQuickUpdateClick = (id, apply) => $(id)?.addEventListener('click', async ({ currentTarget: btn }) => {
        if (btn.disabled) return;
        btn.disabled = true;
        try {
          await apply();
        } finally {
          btn.disabled = false;
        }
      });

      onQuickUpdateClick('build-quick-slot-apply-btn', async () => {
        if (!bState.build) {
          showToast('Build Advisor', 'Import your character first before quick-swapping a single slot.');
          return;
        }
        const slot = $('build-quick-slot-select').value;
        const origBuild = bState.build;
        const origChar = String(origBuild.characterName || '');
        const origImportedAt = origBuild.importedAt || '';
        const origCalcRev = calcRev;
        const origLoadSeq = savedBuildLoadSeq;
        const isSameOrigBuild = () =>
          Boolean(bState.build) &&
          String(bState.build.characterName || '') === origChar &&
          (bState.build.importedAt || '') === origImportedAt &&
          calcRev === origCalcRev &&
          savedBuildLoadSeq === origLoadSeq;
        const text = $('build-quick-slot-text').value.trim() || (await api.readClipboard());
        if (!isSameOrigBuild()) return;
        if (!/^(?:Item Class|Rarity):/m.test(text)) {
          showToast('No Item Found — Gear Not Changed', 'Press Ctrl+C on an item in PoE 2 and click Update Slot, or paste the full text of an item.');
          return;
        }
        const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        const rarity = (/^Rarity:\s*(\w+)/im.exec(text)?.[1] || 'Normal').toLowerCase();
        const nameLines = lines.slice(lines.findIndex((l) => /^Rarity:/i.test(l)) + 1).filter((l) => !/^Item Class:/i.test(l));
        const name = nameLines[0] || 'Updated Item';
        // Only rare and unique items have a name of their own above the base type.
        const baseType = ['rare', 'unique'].includes(rarity) && nameLines[1] && !/^---/.test(nameLines[1]) ? nameLines[1] : name;
        // Properties read "Name: value" and advanced copies add "{ Prefix Modifier ... }" lines. Neither is a modifier.
        const mods = lines.filter((l) => /[+\d%]/.test(l) && !/^\{|^[A-Z][A-Za-z ]*:/.test(l));
        const explicitCount = mods.filter((l) => !/\((?:implicit|rune|enchant)\)$/i.test(l)).length;
        const canAddMods = rarity === 'rare' && !/^(?:(?:Twice )?Corrupted|Mirrored|Sanctified|Unmodifiable|Unidentified)$/im.test(text);
        const nextBuild = {
          ...origBuild,
          equipped: {
            ...(origBuild.equipped || {}),
            [slot]: {
              slot,
              rarity: `${rarity.charAt(0).toUpperCase()}${rarity.slice(1)}`,
              name,
              baseType,
              itemLevel: Number((text.match(/Item Level:\s*(\d+)/i) || [])[1] || 0) || null,
              quality: Number((text.match(/Quality:\s*\+?(\d+)/i) || [])[1] || 0),
              mods,
              openSlots: canAddMods ? Math.max(0, 6 - explicitCount) : 0,
              runes: [],
              corrupted: /\bCorrupted\b/i.test(text),
              mirrored: /^Mirrored$/im.test(text),
              unmodifiable: /^Unmodifiable$/im.test(text),
              sanctified: /^Sanctified$/im.test(text),
            },
          },
          importedAt: new Date().toISOString(),
        };
        // Update rawXml via real headless PoB2 preload API (pobEngineSimulateWhatIf) so subsequent
        // PoB2 Lab & Shopper calculations measure against the NEW item!
        let xmlUpdated = false;
        let updatedSlot = slot;
        if (origBuild.rawXml && typeof api.pobEngineSimulateWhatIf === 'function') {
          try {
            const swapSim = await api.pobEngineSimulateWhatIf({
              rawXml: origBuild.rawXml,
              slot,
              itemText: text,
              exportXml: true,
              characterName: origChar || 'Exile',
            });
            if (!isSameOrigBuild()) {
              showToast('Quick Update Cancelled', 'Active build changed while updating this slot — no gear was overwritten.');
              return;
            }
            const appliedCount = swapSim?.appliedItemCount;
            const itemSwapRejected = Boolean(
              (appliedCount !== undefined && Number(appliedCount) === 0) ||
              (swapSim?.ok && !swapSim?.exportedXml && /no valid|could not parse|slot not found/i.test(String(swapSim?.exportErr || '')))
            );
            if (itemSwapRejected) {
              showToast('Invalid Item Text — Gear Not Changed', swapSim?.exportErr || 'Could not parse a valid PoE 2 item from the pasted text.');
              return;
            }
            // PoB2 puts an item where it fits. "Weapon 1" can be the one of the other weapon set.
            updatedSlot = swapSim?.slots?.[0] || slot;
            const fittingSlot = updatedSlot.replace(/ (?:Swap|Set 3)$/, '');
            if (fittingSlot !== slot) {
              const canChoose = [...$('build-quick-slot-select').options].some(({ value }) => value === fittingSlot);
              showToast('Wrong Slot — Gear Not Changed', `This item goes in ${fittingSlot}, not in ${slot}. ${canChoose ? `Choose ${fittingSlot} and click Update Slot again.` : 'Import your character again to add it.'}`);
              return;
            }
            const prevPending = (origBuild.pendingQuickEdits && typeof origBuild.pendingQuickEdits === 'object')
              ? origBuild.pendingQuickEdits
              : { gear: {}, skills: [] };
            const nextPendingGear = { ...(prevPending.gear || {}) };
            const nextPendingSkills = Array.isArray(prevPending.skills) ? [...prevPending.skills] : [];
            if (swapSim?.ok && swapSim.exportedXml) {
              delete nextPendingGear[slot];
              nextBuild.rawXml = swapSim.exportedXml;
              nextBuild.pendingQuickEdits = { gear: nextPendingGear, skills: nextPendingSkills };
              nextBuild.quickSwapPendingReimport = Boolean(Object.keys(nextPendingGear).length > 0 || nextPendingSkills.length > 0);
              xmlUpdated = true;
            } else {
              nextPendingGear[slot] = nextBuild.equipped[slot];
              nextBuild.pendingQuickEdits = { gear: nextPendingGear, skills: nextPendingSkills };
              nextBuild.quickSwapPendingReimport = true;
            }
          } catch {
            if (!isSameOrigBuild()) {
              showToast('Quick Update Cancelled', 'Active build changed while updating this slot — no gear was overwritten.');
              return;
            }
            const prevPending = (origBuild.pendingQuickEdits && typeof origBuild.pendingQuickEdits === 'object')
              ? origBuild.pendingQuickEdits
              : { gear: {}, skills: [] };
            nextBuild.pendingQuickEdits = {
              gear: { ...(prevPending.gear || {}), [slot]: nextBuild.equipped[slot] },
              skills: Array.isArray(prevPending.skills) ? [...prevPending.skills] : [],
            };
            nextBuild.quickSwapPendingReimport = true;
          }
        } else if (origBuild.rawXml) {
          const prevPending = (origBuild.pendingQuickEdits && typeof origBuild.pendingQuickEdits === 'object')
            ? origBuild.pendingQuickEdits
            : { gear: {}, skills: [] };
          nextBuild.pendingQuickEdits = {
            gear: { ...(prevPending.gear || {}), [slot]: nextBuild.equipped[slot] },
            skills: Array.isArray(prevPending.skills) ? [...prevPending.skills] : [],
          };
          nextBuild.quickSwapPendingReimport = true;
        }
        if (!isSameOrigBuild()) {
          showToast('Quick Update Cancelled', 'Active build changed while updating this slot — no gear was overwritten.');
          return;
        }
        nextBuild._reparseFromRawXml = xmlUpdated;
        nextBuild._expectedSaveRev = origBuild.saveRev;
        nextBuild._preserveDiskTargetIfUnchanged = true;
        nextBuild._origTargetBuildInput = origBuild.targetBuildInput || '';
        nextBuild._updatedGearSlot = slot;
        const saved = await api.pobSaveBuild(nextBuild);
        if (!isSameOrigBuild()) {
          reportLateQuickUpdate(saved, updatedSlot, origChar);
          return;
        }
        if (saved?.stale && saved.currentBuild) {
          adoptNewerSavedCopy(saved);
          showToast('Build Changed Mid-Save', 'Another save updated your build first — refreshed latest state. Click Apply again to retry.');
          return;
        }
        if (saved?.ok !== true || !saved.build) {
          showToast('Gear Slot Save Failed', saved?.error || 'Could not save the updated build. Your original build and draft were kept.');
          return;
        }
        bState.build = saved.build;
        if (saved?.analysis) bState.analysis = saved.analysis;
        bState.pobLab = null;
        bState.scenarios = null;
        bumpCalcRev();
        if (bState.aiPlan) {
          const updatedTime = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
          bState.shopperPlanStale = true;
          bState.aiPlan = { ...bState.aiPlan, staleAfterBuildUpdate: true };
          bState.planOutdatedCharNotice = `Your ${updatedSlot} gear slot was updated at ${updatedTime} since this Shop & Generate Plan ran — recommendations below are preserved for reference, or click Re-Shop Now for fresh picks.`;
        }
        $('build-quick-slot-text').value = '';
        $('build-quick-swap-box').classList.add('hidden');
        if (origBuild.rawXml && !xmlUpdated) {
          showToast('Gear Note Saved — Re-import PoB2 for Exact Math', `${slot} → ${name} (PoB2 XML could not auto-update; re-import before relying on new simulations)`);
        } else {
          showToast('Gear Slot Updated', `${updatedSlot} → ${name}`);
        }
        renderAll();
        runLocalPobLab({ isAuto: true });
      });

      let quickSkillSaveSeq = 0;
      onQuickUpdateClick('build-quick-skill-apply-btn', async () => {
        if (!bState.build) {
          showToast('Build Advisor', 'Import your character first before adding a skill.');
          return;
        }
        const skillName = $('build-quick-skill-name').value.trim();
        const supportsRaw = $('build-quick-skill-supports').value.trim();
        if (!skillName) return;
        const origBuild = bState.build;
        const origChar = origBuild.characterName;
        const origImportedAt = origBuild.importedAt;
        const origLoadSeq = savedBuildLoadSeq;
        const opSeq = ++quickSkillSaveSeq;
        const isSameOrigBuild = () => (
          opSeq === quickSkillSaveSeq &&
          savedBuildLoadSeq === origLoadSeq &&
          bState.build?.characterName === origChar &&
          bState.build?.importedAt === origImportedAt
        );
        const supports = supportsRaw
          ? supportsRaw.split(',').map((s) => s.trim()).filter(Boolean).map((name) => ({
              name, level: 1, quality: 0, enabled: true, isSupport: true,
            }))
          : [];
        const origSkills = Array.isArray(origBuild.skills) ? [...origBuild.skills] : [];
        const existingIdx = origSkills.findIndex(
          (sk) => sk?.activeSkill?.name?.toLowerCase() === skillName.toLowerCase()
        );
        const existingGroup = existingIdx >= 0 ? origSkills[existingIdx] : null;
        // Preserve stable XML socket-group indices for existing groups; mark brand-new Quick Skill notes as pendingNoteOnly with no numeric XML index!
        const group = existingGroup
          ? {
              ...existingGroup,
              label: existingGroup.label || skillName,
              enabled: true,
              activeSkill: {
                ...(existingGroup.activeSkill || {}),
                name: skillName,
                level: existingGroup.activeSkill?.level || (origBuild.level ? Math.min(20, Math.max(1, Math.floor(origBuild.level / 4))) : 1),
                quality: existingGroup.activeSkill?.quality || 0,
                enabled: true,
                isSupport: false,
              },
              supports,
              gems: [{ name: skillName, enabled: true }, ...supports],
            }
          : {
              index: null,
              pendingId: `pending_skill_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              pendingNoteOnly: true,
              label: skillName,
              slot: '',
              enabled: true,
              activeSkill: { name: skillName, level: origBuild.level ? Math.min(20, Math.max(1, Math.floor(origBuild.level / 4))) : 1, quality: 0, enabled: true, isSupport: false },
              supports,
              gems: [{ name: skillName, enabled: true }, ...supports],
            };
        if (existingIdx >= 0) origSkills[existingIdx] = group;
        else origSkills.unshift(group);
        const prevPendingSk = (origBuild.pendingQuickEdits && typeof origBuild.pendingQuickEdits === 'object')
          ? origBuild.pendingQuickEdits
          : { gear: {}, skills: [] };
        const nextPendingSkills = (Array.isArray(prevPendingSk.skills) ? prevPendingSk.skills : [])
          .filter((sk) => String(sk?.activeSkill?.name || sk?.label || '').toLowerCase() !== skillName.toLowerCase());
        nextPendingSkills.unshift(group);
        const nextBuild = {
          ...origBuild,
          skills: origSkills,
          pendingQuickEdits: { gear: { ...(prevPendingSk.gear || {}) }, skills: nextPendingSkills },
          ...(origBuild.rawXml ? { quickSwapPendingReimport: true } : {}),
          importedAt: new Date().toISOString(),
          _expectedSaveRev: origBuild.saveRev,
          _preserveDiskTargetIfUnchanged: true,
          _origTargetBuildInput: origBuild.targetBuildInput || '',
        };
        const saved = await api.pobSaveBuild(nextBuild);
        if (!isSameOrigBuild()) {
          reportLateQuickUpdate(saved, skillName, origChar);
          return;
        }
        if (saved?.stale && saved.currentBuild) {
          adoptNewerSavedCopy(saved);
          showToast('Build Changed Mid-Save', 'Another save updated your build first — refreshed latest state. Click Apply again to retry.');
          return;
        }
        if (saved?.ok !== true || !saved.build) {
          showToast('Skill Save Failed', saved?.error || 'Could not save the updated skill. Your original build and draft were kept.');
          return;
        }
        bState.build = saved.build;
        if (saved?.analysis) bState.analysis = saved.analysis;
        bState.pobLab = null;
        bState.scenarios = null;
        bumpCalcRev();
        if (bState.aiPlan) {
          const updatedTime = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
          bState.shopperPlanStale = true;
          bState.aiPlan = { ...bState.aiPlan, staleAfterBuildUpdate: true };
          bState.planOutdatedCharNotice = `Your skill (${skillName}) was updated at ${updatedTime} since this Shop & Generate Plan ran — recommendations below are preserved for reference, or click Re-Shop Now for fresh picks.`;
        }
        $('build-quick-skill-name').value = '';
        $('build-quick-skill-supports').value = '';
        $('build-quick-swap-box').classList.add('hidden');
        if (bState.build.rawXml) {
          showToast('Skill Note Saved — Re-import PoB2 for Exact Math', `${skillName}${supports.length ? ` (${supports.length} supports)` : ''} (re-import PoB2 XML before relying on new simulations)`);
        } else {
          showToast('Recent Skill Updated', `${skillName}${supports.length ? ` (${supports.length} supports)` : ''}`);
        }
        renderAll();
        runLocalPobLab({ isAuto: true });
      });

      // Playstyle Controls + Optional Slider
      $('build-waystone-select')?.addEventListener('change', async (e) => {
        const tier = e.target.value || 'auto';
        bState.playstyle.waystoneTier = tier;
        (bState.pendingManualPrefs ||= {}).waystoneTier = tier;
        bumpCalcRev();
        const saved = await persistMemoryPatch({ playstyle: { waystoneTier: tier } });
        if (saved) delete bState.pendingManualPrefs.waystoneTier;
        runLabAfterChange();
      });
      $('build-goal-select')?.addEventListener('change', async (e) => {
        const nextGoal = normalizeSharedGoal(e.target.value);
        await saveGuidanceGoalPatch({ targetContent: nextGoal });
      });
      $('build-buttons-select')?.addEventListener('change', async (e) => {
        const nextButtons = normalizeSharedButtons(e.target.value);
        await saveGuidanceGoalPatch({ buttonComfort: nextButtons });
      });
      $('build-trade-mode-select')?.addEventListener('change', async (e) => {
        const mode = e.target.value || 'both';
        bState.playstyle.tradeMode = mode;
        (bState.pendingManualPrefs ||= {}).tradeMode = mode;
        const saved = await persistMemoryPatch({ playstyle: { tradeMode: mode } });
        if (saved) delete bState.pendingManualPrefs.tradeMode;
        if (bState.aiPlan) {
          bState.tradeModeChangedNotice = bState.aiPlan._tradeMode !== bState.playstyle.tradeMode;
          renderInstantAnalysisAndPlan();
          testListingsNewAtTop();
        }
      });
      $('build-slider-auto-chk')?.addEventListener('change', async (e) => {
        const focusBefore = getEffectiveFocusTick();
        const mode = e.target.checked ? 'auto' : 'manual';
        bState.playstyle.sliderMode = mode;
        (bState.pendingManualPrefs ||= {}).sliderMode = mode;
        syncPlaystyleControlsFromState();
        const hasFocusChanged = getEffectiveFocusTick() !== focusBefore;
        if (hasFocusChanged) bumpCalcRev();
        const saved = await persistMemoryPatch({ playstyle: { sliderMode: mode } });
        if (saved) delete bState.pendingManualPrefs.sliderMode;
        if (hasFocusChanged) runLabAfterChange();
      });
      $('build-focus-slider')?.addEventListener('input', (e) => {
        bState.playstyle.focusTick = Number(e.target.value || 4);
        bState.playstyle.sliderMode = 'manual';
        syncPlaystyleControlsFromState();
      });
      $('build-focus-slider')?.addEventListener('change', async () => {
        const focusTick = bState.playstyle.focusTick;
        (bState.pendingManualPrefs ||= {}).focusTick = focusTick;
        (bState.pendingManualPrefs ||= {}).sliderMode = 'manual';
        bumpCalcRev();
        const saved = await persistMemoryPatch({ playstyle: { focusTick, sliderMode: 'manual' } });
        if (saved) {
          delete bState.pendingManualPrefs.focusTick;
          delete bState.pendingManualPrefs.sliderMode;
        }
        runLabAfterChange();
      });
      $('build-budget-select')?.addEventListener('change', (e) => {
        bState.budget = e.target.value || '1-5 div';
        const isCustom = bState.budget === 'custom';
        $('build-custom-budget-row')?.classList.toggle('hidden', !isCustom);
        if (isCustom) $('build-custom-budget-amount')?.focus();
        if (bState.aiPlan) {
          bState.budgetChangedNotice = bState.aiPlan._budget !== getEffectiveBudget();
        }
        renderInstantAnalysisAndPlan();
      });
      $('build-custom-budget-amount')?.addEventListener('input', (e) => {
        bState.customBudgetAmount = e.target.value || '';
        if (bState.aiPlan) {
          bState.budgetChangedNotice = bState.aiPlan._budget !== getEffectiveBudget();
        }
        renderInstantAnalysisAndPlan();
      });
      $('build-custom-budget-currency')?.addEventListener('change', (e) => {
        bState.customBudgetCurrency = e.target.value || 'ex';
        if (bState.aiPlan) {
          bState.budgetChangedNotice = bState.aiPlan._budget !== getEffectiveBudget();
        }
        renderInstantAnalysisAndPlan();
      });

      // Reusable floating ? help circle popovers (hover, focus, or click!)
      (() => {
        if (window.__poe2HelpPopoverWired) return;
        window.__poe2HelpPopoverWired = true;
        let popEl = null;
        let pinnedBtn = null;
        const hidePop = () => {
          if (popEl) { popEl.remove(); popEl = null; }
          pinnedBtn = null;
        };
        const showPop = (btn) => {
          const txt = btn?.dataset?.help || '';
          if (!txt) return;
          if (!popEl) {
            popEl = document.createElement('div');
            popEl.className = 'help-popover-floating';
            document.body.appendChild(popEl);
          }
          popEl.textContent = txt;
          const r = btn.getBoundingClientRect();
          const vw = window.innerWidth || 1280;
          const vh = window.innerHeight || 800;
          popEl.style.left = '0px';
          popEl.style.top = '0px';
          const pr = popEl.getBoundingClientRect();
          let left = r.left + r.width / 2 - pr.width / 2;
          left = Math.max(10, Math.min(vw - pr.width - 10, left));
          let top = r.bottom + 8;
          if (top + pr.height > vh - 10) top = Math.max(10, r.top - pr.height - 8);
          popEl.style.left = `${Math.round(left)}px`;
          popEl.style.top = `${Math.round(top)}px`;
        };
        document.addEventListener('mouseover', (e) => {
          const btn = e.target?.closest?.('.help-circle');
          if (btn) showPop(btn);
        });
        document.addEventListener('mouseout', (e) => {
          const btn = e.target?.closest?.('.help-circle');
          if (btn && pinnedBtn !== btn) hidePop();
        });
        document.addEventListener('click', (e) => {
          const btn = e.target?.closest?.('.help-circle');
          if (btn) {
            e.preventDefault();
            e.stopPropagation();
            if (pinnedBtn === btn) {
              hidePop();
            } else {
              pinnedBtn = btn;
              showPop(btn);
            }
          } else if (pinnedBtn) {
            hidePop();
          }
        });
      })();

      $('build-generate-btn')?.addEventListener('click', handleGeneratePlan);
      document.querySelectorAll('#build-sub-lab .build-export-open-btn').forEach((btn) => {
        btn.addEventListener('click', () => openBuildPlannerExportDrawer());
      });
      document.querySelectorAll('#build-sub-lab .build-coach-selected-btn').forEach((btn) => {
        btn.addEventListener('click', () => sendSelectedToBuildCoach());
      });

      // Delegated Support Gem Hover / Click Popup Tooltip (PoE 2 Gem Card!)
      (() => {
        if (window.__poe2GemTooltipWired) return;
        window.__poe2GemTooltipWired = true;
        let tipEl = null;
        let pinnedSpan = null;
        const hideTip = () => {
          if (tipEl) { tipEl.remove(); tipEl = null; }
          pinnedSpan = null;
        };
        activeGemTooltipCloser = hideTip;
        const showGemTip = (span) => {
          const gKey = span?.dataset?.gemKey || '';
          const g = bState.supportGemCatalog.get(gKey);
          if (!g) return;
          if (!tipEl) {
            tipEl = document.createElement('div');
            tipEl.className = 'gem-tooltip-floating';
            document.body.appendChild(tipEl);
          }
          const colCls = g.color === 'Strength' ? 'gem-str' : g.color === 'Dexterity' ? 'gem-dex' : g.color === 'Intelligence' ? 'gem-int' : '';
          const metaBits = [];
          if (g.lineage) metaBits.push('Lineage Support (Endgame Chase)');
          else if (Number(g.tier) > 0) metaBits.push(`Support Gem Tier ${g.tier}`);
          const gemLevel = Number(g.levelRequirement ?? g.reqLevel);
          if (gemLevel > 0) metaBits.push(`Requires Level ${gemLevel}`);
          if (g.costMultiplier) metaBits.push(`Cost Multiplier: ${g.costMultiplier}%`);
          const statsHtml = Array.isArray(g.statLines) && g.statLines.length
            ? `<div class="gem-tip-stats">${g.statLines.flatMap((l) => String(l || '').split('\n')).filter(Boolean).map((l) => `<div>• ${esc(l)}</div>`).join('')}</div>`
            : '';
          tipEl.innerHTML = `
            <div class="gem-tip-header ${colCls}">
              <div class="gem-tip-name">${esc(g.name)}</div>
              <div class="gem-tip-tags">${esc(g.tagString || (g.color ? `Support, ${g.color}` : 'Support Gem'))}</div>
            </div>
            <div class="gem-tip-body">
              ${metaBits.length ? `<div class="gem-tip-meta">${esc(metaBits.join(' · '))}</div>` : ''}
              ${g.description ? `<div class="gem-tip-desc">${esc(g.description)}</div>` : ''}
              ${statsHtml}
              <div class="gem-tip-pob">
                <strong>PoB2 Impact:</strong> ${fmtDelta(g.dpsDeltaPct)} ${esc(g.metricLabel || 'DPS')}${g.manaCostDelta > 0 ? ` · +${g.manaCostDelta} mana/cast` : ''}${g.replaces ? ` · replaces ${esc(g.replaces)}` : ''}
                ${g.warnings?.length ? `<div style="color:#fca5a5;margin-top:2px;">⚠ ${esc(g.warnings.join(' · '))}</div>` : ''}
              </div>
            </div>
          `;
          const r = span.getBoundingClientRect();
          const vw = window.innerWidth || 1280;
          const vh = window.innerHeight || 800;
          tipEl.style.left = '0px';
          tipEl.style.top = '0px';
          const pr = tipEl.getBoundingClientRect();
          let left = r.right + 10;
          if (left + pr.width > vw - 10) left = Math.max(10, r.left - pr.width - 10);
          let top = r.top - 10;
          if (top + pr.height > vh - 10) top = Math.max(10, vh - pr.height - 10);
          tipEl.style.left = `${Math.round(left)}px`;
          tipEl.style.top = `${Math.round(top)}px`;
        };
        document.addEventListener('mouseover', (e) => {
          const sp = e.target?.closest?.('.gem-name-tip');
          if (sp) showGemTip(sp);
        });
        document.addEventListener('mouseout', (e) => {
          const sp = e.target?.closest?.('.gem-name-tip');
          if (sp && pinnedSpan !== sp) hideTip();
        });
        document.addEventListener('click', (e) => {
          const sp = e.target?.closest?.('.gem-name-tip');
          if (sp) {
            e.preventDefault();
            e.stopPropagation();
            if (pinnedSpan === sp) hideTip();
            else { pinnedSpan = sp; showGemTip(sp); }
          } else if (pinnedSpan) {
            hideTip();
          }
        });
      })();
      // Delegated floating hover/focus tooltip explaining why skill-gated buttons are greyed out & where to select skills!
      (() => {
        if (window.__poe2SkillLockTipWired) return;
        window.__poe2SkillLockTipWired = true;
        let lockTipEl = null;
        let activeAnchor = null;
        const hideLockTip = () => {
          if (activeAnchor) {
            activeAnchor.removeAttribute('aria-describedby');
            activeAnchor = null;
          }
          if (lockTipEl) { lockTipEl.remove(); lockTipEl = null; }
        };
        activeSkillLockTipCloser = hideLockTip;
        const showLockTip = (target) => {
          if (!target?.classList?.contains('skill-gate-locked')) return;
          if (activeAnchor && activeAnchor !== target) activeAnchor.removeAttribute('aria-describedby');
          activeAnchor = target;
          if (!lockTipEl) {
            lockTipEl = document.createElement('div');
            lockTipEl.id = 'skill-lock-tooltip-active';
            lockTipEl.role = 'tooltip';
            lockTipEl.className = 'skill-lock-tooltip';
            document.body.appendChild(lockTipEl);
          }
          target.setAttribute('aria-describedby', 'skill-lock-tooltip-active');
          lockTipEl.innerHTML = '<strong>⚠ Select a Main Damage Skill first</strong>This action needs your main damage skill(s) to calculate real upgrades. Go to <span class="gold-hint">Character Snapshot → 💎 Main Damage Skill(s)</span> on the left panel and check the skill(s) that deal your main damage.';
          const r = target.getBoundingClientRect();
          const vw = window.innerWidth || 1280;
          const vh = window.innerHeight || 800;
          lockTipEl.style.left = '0px';
          lockTipEl.style.top = '0px';
          const pr = lockTipEl.getBoundingClientRect();
          let left = r.left + r.width / 2 - pr.width / 2;
          left = Math.max(10, Math.min(vw - pr.width - 10, left));
          let top = r.bottom + 8;
          if (top + pr.height > vh - 10) top = Math.max(10, r.top - pr.height - 8);
          lockTipEl.style.left = `${Math.round(left)}px`;
          lockTipEl.style.top = `${Math.round(top)}px`;
        };
        document.addEventListener('mouseover', (e) => {
          const lockedBtn = e.target?.closest?.('.skill-gate-locked');
          if (lockedBtn) showLockTip(lockedBtn);
        });
        document.addEventListener('mouseout', (e) => {
          const lockedBtn = e.target?.closest?.('.skill-gate-locked');
          if (lockedBtn && !lockedBtn.contains(e.relatedTarget)) hideLockTip();
        });
        document.addEventListener('focusin', (e) => {
          const lockedBtn = e.target?.closest?.('.skill-gate-locked');
          if (lockedBtn) showLockTip(lockedBtn);
        });
        document.addEventListener('focusout', (e) => {
          const lockedBtn = e.target?.closest?.('.skill-gate-locked');
          if (lockedBtn) hideLockTip();
        });
      })();

      $('build-lab-refresh-btn')?.addEventListener('click', () => runLocalPobLab({ forceRefreshAnoints: false, isAuto: false, explicitRefresh: true }));
      $('build-lab-cancel-btn')?.addEventListener('click', async () => {
        bState.pendingLabRescan = false;
        pendingLabExplicitRefresh = false;
        pendingLabAnointRefresh = false;
        if (api.pobEngineCancel) await api.pobEngineCancel();
      });
      $('build-lab-anoint-refresh-btn')?.addEventListener('click', () => runLocalPobLab({ forceRefreshAnoints: true, isAuto: false, explicitRefresh: true }));
      const handleLocatePobFolder = async () => {
        if (!api.pobPickCustomDir) return;
        const res = await api.pobPickCustomDir();
        if (res?.ok) {
          showToast('PoB2 Folder Linked!', res.dir);
          await refreshStatus();
          if (bState.build?.rawXml) runLocalPobLab({ isAuto: true });
        } else if (res?.error) {
          showToast('Invalid Folder', res.error);
        }
      };
      $('build-pob-locate-btn')?.addEventListener('click', handleLocatePobFolder);
      $('build-pob-locate-top-btn')?.addEventListener('click', handleLocatePobFolder);
      document.querySelectorAll('.build-goal-quick-btn').forEach((btn) => {
        btn.addEventListener('click', () => handleGoalQuickAction(btn.dataset.goal || 'dying'));
      });

      // Build Coach Controls
      $('build-ask-send-btn')?.addEventListener('click', () => handleBuildCoachSend());
      $('build-council-count-select')?.addEventListener('change', () => {
        if ($('build-council-count-select')) $('build-council-count-select').dataset.inlineEdited = '1';
        if (typeof syncInlineBuildCouncilControls === 'function') syncInlineBuildCouncilControls();
      });
      $('build-council-arbiter-select')?.addEventListener('change', () => {
        if ($('build-council-arbiter-select')) $('build-council-arbiter-select').dataset.inlineEdited = '1';
      });
      $('build-council-customize-btn')?.addEventListener('click', () => {
        if (typeof switchTab === 'function') switchTab('aiSetup');
        const det = $('ai-council-settings-details');
        if (det) det.open = true;
      });
      $('ai-council-slot-count')?.addEventListener('change', () => {
        if ($('ai-council-slot-count')) $('ai-council-slot-count').dataset.userEdited = '1';
        if (typeof renderPublicCouncilSettingsEditor === 'function') renderPublicCouncilSettingsEditor();
      });
      $('ai-council-arbiter-slot')?.addEventListener('change', () => {
        if ($('ai-council-arbiter-slot')) $('ai-council-arbiter-slot').dataset.userEdited = '1';
      });
      $('build-ask-input')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          handleBuildCoachSend();
        }
      });

      document.querySelectorAll('.build-starter-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (!bState.build) {
            showToast('Import Character First', 'Import your character before messaging Build Coach.');
            return;
          }
          const inp = $('build-ask-input');
          if (inp) {
            inp.value = btn.dataset.prompt || '';
            inp.focus();
          }
        });
      });

      $('build-coach-attach-clip-btn')?.addEventListener('click', async () => {
        if (!bState.build) {
          showToast('Import Character First', 'Import your character before simulating and attaching a copied item.');
          return;
        }
        const turnChar = bState.build.characterName;
        const turnRev = calcRev;
        const text = (await api.readClipboard?.()) || '';
        if (!text || !/Rarity:/i.test(text)) {
          showToast('Copy an Item First', 'Hover any item in PoE 2 (or click Copy on Trade) and press Ctrl+C, then click Attach!');
          return;
        }
        const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        const label = lines.find((l) => !/^Item Class|^Rarity|^---/.test(l)) || 'Copied Item';
        let detail = '';
        if (bState.build?.rawXml && bState.engineStatus?.available && api.pobEngineSimulateItem) {
          const selGroups = getResolvedSelectedSkillGroups();
          const campCtx = detectCampaignContext();
          const clipLiveLvl = getLiveCharLevel();
          const sim = await api.pobEngineSimulateItem({
            characterName: turnChar,
            rawXml: bState.build.rawXml,
            itemText: text,
            waystoneTier: getEffectiveWaystoneTier(bState.playstyle),
            campaignAct: campCtx.actNum || undefined,
            liveCharLevel: clipLiveLvl,
            farmingGoal: bState.playstyle.farmingGoal,
            focusTick: getEffectiveFocusTick(),
            selectedSkillGroups: selGroups.length ? selGroups : undefined,
          });
          if (sim?.ok && calcRev === turnRev) {
            detail = formatSimDetailForCoach(sim);
            showToast('Item Attached with PoB2 Preview!', detail);
          }
        }
        if (bState.build?.characterName !== turnChar) return;
        attachChipToCoach({ type: 'Copied Item', label, detail, itemText: text, calcRev: detail ? turnRev : undefined }, { jumpToCoach: true });
      });

      $('build-coach-history-toggle-btn')?.addEventListener('click', () => {
        $('build-history-panel')?.classList.toggle('hidden');
        renderHistoryPanel();
      });

      $('build-coach-dream-btn')?.addEventListener('click', () => runDreamConsolidation({ clearAfter: true }));
      $('build-coach-clear-btn')?.addEventListener('click', () => clearActiveCoachChat({ silent: false }));
      $('build-intake-save-btn')?.addEventListener('click', () => saveCoachIntake());
      $('build-intake-skip-btn')?.addEventListener('click', () => saveCoachIntake({ skip: true }));
      $('build-intake-edit-btn')?.addEventListener('click', openCoachIntakeEdit);
      $('build-coach-goals-btn')?.addEventListener('click', openCoachIntakeEdit);
      $('build-goal-edit-btn')?.addEventListener('click', openCoachIntakeEdit);
      $('build-goal-undo-btn')?.addEventListener('click', undoCoachGoalUpdate);

      api.onPobInstallProgress?.((data) => {
        const st = $('build-pob-progress');
        if (!st) return;
        st.textContent = data?.message || '';
        st.classList.remove('hidden');
      });

      api.onPobImported?.(async (data) => {
        const build = data?.build;
        if (!build) return;
        // Already saved under its own character name. A last seen name that is not confirmed gives way to it.
        const confirmedName = getConfirmedCharName();
        if (confirmedName && !isSameCharName(build.characterName, confirmedName)) {
          showToast('Build Saved for Another Character', `Saved ${build.characterName || 'the import'} without replacing your active character (${confirmedName}).`);
          return;
        }
        importSessionGen += 1;
        window.POE2_SYNC_POB_QUEST_BUFFS?.(build);
        const st = $('build-pob-progress');
        if (st) {
          st.textContent = data.message || `✅ Imported ${build.characterName}!`;
          st.classList.remove('hidden');
        }
        if (!(await adoptImportedBuild(build, data.analysis || null, { checkedInPobNow: true }))) return;
        showToast(
          'Character Imported from PoB2!',
          hasSelectedMainSkills()
            ? `${build.characterName} · ${getLabStartHint('Syncing local PoB2 Lab...')}`
            : `${build.characterName} · Select your Main Damage Skill(s) on the left panel!`
        );
        runLocalPobLab({ forceRefreshAnoints: false, isAuto: true });
      });
    }

    // The last identity the game log reported, so a repeat of it is not mistaken for a character switch.
    let activeIdentity = {
      name: String(state.autoCharacter?.name || '').trim(),
      confirmed: Boolean(getConfirmedCharName()),
    };

    const controller = {
      init() {
        wireEvents();
        if ($('build-autoclose-pob-chk')) $('build-autoclose-pob-chk').checked = Boolean(state.clientConfig?.autoClosePobAfterImport);
        if (!slimModeEnabled()) {
          refreshTradeBrowserLabel();
          refreshStatus();
        }
        loadSavedBuildIfAny();
      },
      onTabOpened() {
        buildTabOpened = true;
        if ($('build-autoclose-pob-chk')) $('build-autoclose-pob-chk').checked = Boolean(state.clientConfig?.autoClosePobAfterImport);
        refreshTradeBrowserLabel();
        refreshStatus();
        renderCoachFreshnessBanner();
        if (!bState.build) loadSavedBuildIfAny();
        if (bState.activeSubTab === 'coach' && shouldAutoScrollCoachThread()) window.POE2_SCROLL_CHAT_BOTTOM?.($('build-coach-thread'), { force: true });
      },
      onZoneChanged() {
        syncPlaystyleControlsFromState();
        const scenarioSwitched = Boolean(bState.build) && getScenarioKey() !== calcRevScenario;
        if (scenarioSwitched) bumpCalcRev();
        if (bState.labDeferredUntilTown || scenarioSwitched) runLocalPobLab({ isAuto: true });
      },
      onHidden() {
        buildTabOpened = false;
        hideActiveGemTooltip();
      },
      onSlimModeChanged() {
        if (slimModeEnabled()) {
          bState.labDeferredUntilTown = false;
          if (!pendingLabExplicitRefresh) bState.pendingLabRescan = false;
          // Discard stale work after any in-flight automatic native calculation returns.
          if ((bState.loadingLab && !activeLabExplicitRefresh) || bState.shopperSimActive) bumpCalcRev();
          updateShopperProgressDom();
        }
        renderLabEnginePill();
        if (bState.build && bState.aiPlan) renderInstantAnalysisAndPlan();
      },
      onCharacterChanged(ch) {
        const nextName = String(ch?.name || '').trim();
        if (!nextName) {
          activeIdentity = { name: '', confirmed: false };
          setPasteIdentityQuestion(null);
          importSessionGen += 1; savedBuildLoadSeq += 1; adviceRev += 1;
          clearCurrentBuild();
          return;
        }
        const confirmed = ch.identityConfirmed !== false;
        const renamed = !isSameCharName(nextName, activeIdentity.name);
        const newlyConfirmed = confirmed && !activeIdentity.confirmed;
        activeIdentity = { name: nextName, confirmed };
        if (renamed) {
          importSessionGen += 1;
          bState.pendingManualPrefs = {};
          setPasteIdentityQuestion(null);
        }
        syncPlaystyleControlsFromState();
        if (!isSameCharName(bState.build?.characterName, nextName)) {
          // Only a confirmed identity may take the loaded build away. A repeat of the known one leaves a build
          // the player opened by hand alone.
          if ((confirmed || !bState.build) && (renamed || newlyConfirmed)) {
            // Only a label has a space in it. Such a build may belong to the character the log has just named.
            if (!/\s/.test(bState.build?.characterName || '')) clearCurrentBuild();
            loadSavedBuildIfAny();
          }
        } else {
          renderCoachFreshnessBanner();
          // Zero-lag smart level-up check: stop immediately if nothing in PoB2 changes at this new level!
          if (!doesLevelChangeAffectPob(calcRevLevel, getPobCharLevel(), bState.playstyle) && getScenarioKey() === calcRevScenario) {
            return;
          }
          // Invalidate prior-level Lab freshness immediately (even in Slim/manual mode!) so Quick Help, Coach,
          // and Shopper never accept stale lower-level PoB2 Lab calculations as current!
          bumpCalcRev();
          runLocalPobLab({ isAuto: true });
        }
      },
      onSettingsChanged({ leagueChanged = false } = {}) {
        adviceRev += 1;
        if (leagueChanged) {
          priceRequest++;
          pricePending = null;
          bState.emotionPrices = null;
          if (bState.aiPlan) {
            bState.leagueChangedNotice = bState.aiPlan._league !== getCurrentLeague();
            renderInstantAnalysisAndPlan();
          }
          if (bState.pobLab && Array.isArray(bState.pobLab.anointments) && bState.pobLab.anointments.length) {
            // Immediately strip stale prior-league anointment prices before fetching fresh league quotes!
            bState.pobLab = { ...bState.pobLab, anointments: priceAnointments(bState.pobLab.anointments) };
            renderLabView();
            fetchEmotionPricesIfNeeded().then(() => {
              if (bState.pobLab && Array.isArray(bState.pobLab.anointments)) {
                bState.pobLab = { ...bState.pobLab, anointments: priceAnointments(bState.pobLab.anointments) };
                renderLabView();
              }
            }).catch(() => {
              renderLabView();
            });
          }
        }
      },
    };
    window.POE2_BUILD_COACH_BRIDGE = {
      refusesOffPcData, ensureSavedBuildNames, savedPairNames, savedPairRequest,
      mentionsSavedBuild: question => {
        const names=bState.status?.savedBuilds;
        return Array.isArray(names) && names.length>0 &&
          findMentionedSavedBuilds(question,names,{currentBuildNames:currentCoachBuildNames(bState.build)}).length>0;
      },
      getAskPobContext: characterName => {
        if (!characterName || bState.build?.characterName?.toLowerCase() !== characterName.toLowerCase()) return null;
        return {
          waystoneTier: getEffectiveWaystoneTier(),
          farmingGoal: bState.playstyle.farmingGoal,
          campaignAct: detectCampaignContext().actNum || undefined,
          liveCharLevel: getLiveCharLevel() || undefined,
          selectedSkillGroups: getResolvedSelectedSkillGroups(),
        };
      },
      hasBuild: () => Boolean(bState.build),
      hasSavedPair: question => Boolean(savedPairRequest(question)),
      getBuildInfo: () => {
        const b = bState.build;
        if (!b) return null;
        const gearList = Object.entries(b.equipped || {})
          .slice(0, 8)
          .map(([slot, it]) => `${slot}: ${it?.name || it?.baseType || 'Equipped'}`);
        const skillList = (b.skills || [])
          .filter((sk) => sk.enabled && sk.activeSkill)
          .slice(0, 6)
          .map((sk) => `${sk.activeSkill.name} (${(sk.supports || []).filter((g) => g.enabled).map((g) => g.name).join(', ') || 'no supports'})`);
        return {
          characterName: b.characterName || 'Exile',
          level: b.level || '?',
          className: b.ascendClassName || b.className || 'Exile',
          mainSkillName: b.mainSkillName || '',
          selectedMainSkills: getResolvedSelectedSkillLabels(),
          maxSupportTier: Number(bState.playstyle?.maxSupportTier || 0),
          updatedAt: b.importedAt || null,
          confirmed: Boolean(bState.freshnessConfirmedAt && Date.now() - bState.freshnessConfirmedAt < 30 * 60_000 && getLiveCharLevel() <= Number(b.level || 0)),
          passiveCount: b.passiveNodeCount || 0,
          gearList,
          skillList,
        };
      },
      renderSimReceiptHtml: renderCoachVerifiedSimsHtml,
      verificationEvidence: coachVerificationEvidence,
      verificationPreview: coachWarningPreview,
      renderReplyActions: renderCoachReplyActions,
      bindReplyActions: bindCoachReplyActions,
      confirmFreshNow: () => {
        bState.freshnessConfirmedAt = Date.now();
        renderCoachFreshnessBanner();
      },
      triggerUpdatePob: updateCharacterSheet,
      runDream: () => runDreamConsolidation({ clearAfter: false, allowProvider: true }),
      clearActiveChat: (opts) => clearActiveCoachChat(opts),
      applyRecommendedMainSkills: (skillNames, opts) => applyRecommendedMainSkills(skillNames, opts),
      attachCopiedItem: async () => {
        if (!bState.build) return null;
        const turnChar = bState.build?.characterName || '';
        const turnRev = calcRev;
        const text = (await api.readClipboard?.()) || '';
        if (!text || !/Rarity:/i.test(text)) return null;
        const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        const label = lines.find((l) => !/^Item Class|^Rarity|^---/.test(l)) || 'Copied Item';
        let detail = '';
        if (bState.build?.rawXml && bState.engineStatus?.available && api.pobEngineSimulateItem) {
          try {
            const selGroups = getResolvedSelectedSkillGroups();
            const campCtx = detectCampaignContext();
            const bridgeLiveLvl = getLiveCharLevel();
            const sim = await api.pobEngineSimulateItem({
              characterName: turnChar,
              rawXml: bState.build.rawXml,
              itemText: text,
              waystoneTier: getEffectiveWaystoneTier(bState.playstyle),
              campaignAct: campCtx.actNum || undefined,
              liveCharLevel: bridgeLiveLvl,
              farmingGoal: bState.playstyle.farmingGoal,
              focusTick: getEffectiveFocusTick(),
              selectedSkillGroups: selGroups.length ? selGroups : undefined,
            });
            if (bState.build?.characterName !== turnChar) return null;
            if (sim?.ok) detail = formatSimDetailForCoach(sim);
          } catch { /* ignore */ }
        }
        return { type: 'Copied Item', label, detail, itemText: text, calcRev: detail ? turnRev : undefined };
      },
      askDirect: async ({ message, answeringFor = null, extraChips = [], screenshots = [], onStatus = null, useCouncilOverride = false }) => {
        // Ask owns saved comparisons even when another character is loaded.
        const pair = !answeringFor && savedPairRequest(message);
        if (answeringFor?.savedPairQuestion || pair) {
          const original=answeringFor?.savedPairQuestion;
          const question=original && !useCouncilOverride ? savedPairClarification(original,message) : message;
          const savedBuildNames=pair ? pair.names : savedPairNames(question);
          if ((!pair && savedBuildNames.length!==2) || refusesOffPcData(question) ||
              original && JSON.stringify(savedBuildNames)!==JSON.stringify(savedPairNames(original)))
            return {ok:false,stale:true,error:STALE_COACH_TURN};
          const generation = savedBuildLoadSeq;
          const res = await fetchForLoadedBuild('/api/build/chat', { method:'POST',
            body:JSON.stringify({question,savedBuildNames,pobEngineAvailable:false,webSearch:false,
              attachments:extraChips,screenshots,...checkedCoachCouncil(useCouncilOverride)}) });
          if (generation!==savedBuildLoadSeq) return {ok:false,stale:true,error:STALE_COACH_TURN};
          return {...res,reply:res.answer || res.error,coachQuestion:question,savedPairQuestion:question,savedPairNames:savedBuildNames};
        }
        const res = await executeCoachTurn({
          answeringFor,
          question: String(message || '').trim() || 'Analyze my build and attached items.',
          extraAttachments: extraChips,
          screenshots,
          useCouncilOverride:useCouncilOverride===true,
          source: 'ask',
          onStatus,
        });
        if (res?.stale) return { ...res, error: STALE_COACH_TURN };
        if (res?.ok && res.shouldAutoDream) {
          runDreamConsolidation({ clearAfter: false }).catch(() => {});
        }
        return res;
      },
      // Files a Quick Help or Shopper reply under the character it was asked for. Resolves true only once it is
      // stored there, so the caller can offer it again after a failed save.
      receiveFeatureAgentAnswer: async (rec, { isReplay = false } = {}) => {
        const panel = FEATURE_ANSWER_PANELS[rec?.feature];
        const owner = String(rec?.characterName || '').trim();
        const questionId = String(rec?.questionId || '').trim();
        if (!panel || !owner || !questionId) return false;
        const saveSeq = ++memorySaveSeq;
        let saved = null;
        try {
          saved = await api.pobSaveMemory(owner, {
            upsertFeatureAnswer: {
              feature: rec.feature,
              questionId,
              answer: rec.answer,
              answeredAt: rec.answeredAt,
              answerRevision: rec.answerRevision,
              agentName: rec.agentName,
              title: rec.title,
              zone: rec.zone,
              league: rec.league,
            },
          });
        } catch {
          return false;
        }
        const stored = saved?.featureAnswers?.[rec.feature]?.find((a) => a.questionId === questionId);
        if (!stored || stored.answerRevision < Number(rec.answerRevision || 0)) return false;
        const isLoaded = isSameCharName(bState.build?.characterName, saved.characterName);
        if (isLoaded) {
          if (!isReplay) openFeatureAnswers.add(`${rec.feature}|${questionId}`);
          adoptSavedMemory(saved, saveSeq);
        }
        if (isReplay) return true;
        if (isLoaded) {
          window.POE2_NOTIFY_AI_READY?.({
            badge: `🤖 ${rec.agentName || 'Local AI Agent'} · ${panel.title}`,
            meta: rec.title || panel.title,
            preview: rec.tldr || rec.answer,
            targetTab: 'build',
            targetSubTab: panel.subTab,
          });
        } else {
          showToast(`${panel.title} Reply Saved`, `Your agent answered a question about ${saved.characterName}. The reply is saved with that character's build.`);
        }
        return true;
      },
      receiveLocalAgentAnswer: (() => {
        // One write at a time per character, so answers that arrive together cannot overwrite each other,
        // the archived history or the saved goals.
        const charQueues = new Map();
        const enqueueForKey = (key, fn) => {
          const prev = charQueues.get(key) || Promise.resolve();
          const next = prev.catch(() => {}).then(fn);
          charQueues.set(key, next);
          next.finally(() => {
            if (charQueues.get(key) === next) charQueues.delete(key);
          });
          return next;
        };
        // Questions from older versions did not record their character. The chat that holds the question tells;
        // up to v1.3.26 its waiting message had the question's ID only in its text.
        const findChatOf = async (qid) => {
          const holds = (memory) => [...(memory?.chatMessages || []), ...(memory?.chatArchive || [])].some((m) =>
            m?.role === 'assistant' && (m.questionId ? String(m.questionId).trim() === qid : String(m.text).includes(qid)));
          if (!qid) return '';
          if (bState.build && holds(bState.memory)) return bState.build.characterName;
          const { savedBuilds = [] } = (await api.pobGetStatus?.()) || {};
          for (const { characterName } of savedBuilds) if (holds(await api.pobLoadMemory(characterName))) return characterName;
          return '';
        };
        // Resolves null when the reply names no character and no saved chat holds its question.
        return async (rec, { isReplay = false } = {}) => {
          if (!rec || !rec.answer) return false;
          const qid = rec.questionId ? String(rec.questionId).trim() : '';
          let owner = String(rec.characterName || '').trim();
          try {
            owner ||= await findChatOf(qid);
          } catch {
            return false; // a chat that cannot be read may be the one
          }
          if (!owner) return null;
          const msg = {
            role: 'assistant',
            text: String(rec.answer || ''),
            modelLabel: `🤖 ${rec.agentName || 'Local AI Agent'}`,
            at: rec.answeredAt || new Date().toISOString(),
            answeredAt: rec.answeredAt || new Date().toISOString(),
            ...(Number.isInteger(Number(rec.answerRevision)) && Number(rec.answerRevision) > 0
              ? { answerRevision: Number(rec.answerRevision) }
              : {}),
            questionId: qid || null,
            pendingLocalAgent: false,
          };
          const isLoaded = isSameCharName(bState.build?.characterName, owner);
          const waiting = isLoaded && qid
            ? [...(bState.memory?.chatMessages || []), ...(bState.memory?.chatArchive || [])].find((m) => m?.role === 'assistant' && String(m.questionId || '').trim() === qid)
            : null;
          const {coachBugBundle,verificationWarnings}=coachVerificationEvidence(rec);
          // The correction actions under a reply need to know whose build it was about, and which import of it.
          msg.forChar = isLoaded ? bState.build.characterName : owner;
          msg.forImportedAt = rec.importedAt || waiting?.forImportedAt || (isLoaded ? bState.build?.importedAt : null) || null;
          if (coachBugBundle) msg.coachBugBundle = coachBugBundle;
          if (verificationWarnings.length) msg.verificationWarnings=verificationWarnings;
          return enqueueForKey(owner.toLowerCase(), async () => {
            const saveSeq = ++memorySaveSeq;
            try {
              // The saved memory decides which revision wins, so nothing is compared or skipped here.
              const saved = await api.pobSaveMemory(owner, {
                upsertLocalAgentMessage: msg,
                ...(isReplay ? { upsertLocalAgentMessageReplay: true } : {}),
              });
              if (!saved || typeof saved !== 'object') return false;
              if (isSameCharName(bState.build?.characterName, saved.characterName)) {
                const { goalChange, ...savedMemory } = saved;
                adoptSavedMemory(savedMemory, saveSeq);
                renderCoachThread();
                if (!isReplay) {
                  window.POE2_NOTIFY_AI_READY?.({
                    badge: `${msg.modelLabel} · Build Coach`,
                    meta: rec.title || 'Build Coach',
                    preview: coachWarningPreview(rec.verificationPreview, coachBugBundle?.checks) ||
                      (verificationWarnings.length ? 'Check Build Coach before making these changes.' : rec.tldr || 'Open Build Coach to read the reply.'),
                    targetTab: 'build',
                    targetSubTab: 'coach',
                  });
                }
              } else if (!isReplay) {
                showToast('Build Coach Reply Saved', `Your agent answered a question about ${saved.characterName}. The reply is saved in that character's coach chat.`);
              }
              return true;
            } catch {
              return false;
            }
          });
        };
      })(),
    };
    return controller;
  }

  window.createBuildAdvisor = createBuildAdvisor;
})();

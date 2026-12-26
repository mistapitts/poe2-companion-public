'use strict';

const { rows } = require('./pack-contract');
const normalize = s => String(s || '').normalize('NFKC').toLowerCase().trim();
const values = v => Array.isArray(v) ? v : [];
const stateWords = s => normalize(s).match(/[\p{L}\p{N}]+/gu) || [];
const statePhrase = s => stateWords(s).join(' ');
function stateAliases(s) {
  const parts = stateWords(s);
  const phrases = [parts.join(' ')];
  for (let i=0;i<parts.length;i++) for (let n=2;n<=4 && i+n<=parts.length;n++) phrases.push(parts.slice(i,i+n).join(' '));
  return phrases.filter(Boolean);
}
const words = s => normalize(s).match(/[\p{L}\p{N}_'-]+/gu) || [];
const PREAMBLE = "Judgment patterns below guide what to check and surface creator trade-offs; local calculations and the player's saved goals/habits remain authoritative.";
const badStatus = s => ['joke','retracted'].includes(normalize(s));
function compatible(pack, card) {
  const family = card.layer2?.patchFamily;
  if (family !== undefined && family !== pack.patchFamily) return false;
  const raw = family || card.layer2?.patch;
  const patch = String(raw || '');
  return card.layer2?.game === pack.game && (patch === pack.patchFamily || patch.startsWith(pack.patchFamily + '.')) &&
    ![card.confidence,card.verifiedStatus,card.layer1?.confidence,card.layer2?.confidence,card.layer2?.verifiedStatus].some(badStatus) &&
    !values(card.layer2?.citations).some(cite => badStatus(cite?.status) || badStatus(cite?.confidence));
}
function createCardRetriever(pack, { pinnedLessons = [] } = {}) {
  const cards = rows(pack.cards,'cards').filter(card => compatible(pack,card));
  const inverted = new Map();
  const score = { state:40, diagnostic:35, family:30, entity:25, keyword:15 };
  function index(kind,value,i) {
    const key = kind + ':' + normalize(value);
    if (!inverted.has(key)) inverted.set(key,new Set());
    inverted.get(key).add(i);
  }
  for (const [i,card] of cards.entries()) {
    const signals = card.layer1?.matchSignals || {};
    for (const [kind, list] of Object.entries({ state:[...values(signals.states),...values(card.layer2.states)], diagnostic:signals.diagnosticCodes,
      family:signals.statFamilies, entity:card.layer2.worksWith, keyword:signals.keywords })) {
      for (const value of values(list)) {
        if(kind==='state') for(const phrase of stateAliases(value)) index(kind,phrase,i);
        else { index(kind,value,i); if(kind==='keyword') for(const word of words(value)) index(kind,word,i); }
      }
    }
  }
  const knownEntities = [...inverted.keys()].filter(k=>k.startsWith('entity:')).map(k=>k.slice(7));
  const render = card => {
    const disagreements = values(card.layer2.disagreements).filter(row=>row?.summary || row?.stance)
      .map(row=>String(row.stance || '') + (row.summary ? ': ' + row.summary : ''));
    return [card.layer1?.lesson,card.layer2?.example,card.layer2?.check,
      disagreements.length ? 'Different approaches: ' + disagreements.join(' / ') : ''].filter(Boolean).join('\n');
  };
  return function retrieve(input = {}, opts = {}) {
    const council = opts.council === true, maxCards = council ? 8 : 5, maxChars = council ? 3400 : 2200;
    const weights = new Map(), question = ' ' + normalize(input.question).replace(/[^\p{L}\p{N}_' -]+/gu,' ') + ' ';
    for (const [kind,list] of Object.entries({state:input.states,diagnostic:input.diagnosticCodes,family:input.statFamilies,
      entity:[...values(input.entities),...knownEntities.filter(e=>question.includes(' '+e+' '))],keyword:words(question)})) {
      if(kind==='state') {
        const matched = new Set(values(list).flatMap(value=>[...stateAliases(value),statePhrase(value)]).flatMap(key=>[...(inverted.get(kind+':'+key) || [])]));
        for (const i of matched) weights.set(i,(weights.get(i)||0)+score[kind]);
      } else for (const key of new Set(values(list).map(normalize))) for (const i of inverted.get(kind+':'+key) || []) weights.set(i,(weights.get(i)||0)+score[kind]);
    }
    const matches = [...weights].map(([i,n])=>({ card:cards[i], score:n+(cards[i].layer1?.hasDisagreement || values(cards[i].layer2.disagreements).length ? 10 : 0) }))
      .filter(row=>row.score>=25).sort((a,b)=>b.score-a.score || String(a.card.id).localeCompare(String(b.card.id)));
    let prompt = [PREAMBLE,...pinnedLessons.map(row=>typeof row==='string'?row:row.lesson).filter(Boolean)].join('\n').slice(0,maxChars);
    const included = [];
    for (const row of matches) {
      if(included.length>=maxCards) break;
      const body=render(row.card);
      if(body && prompt.length+2+body.length<=maxChars){ included.push(row); prompt+='\n\n'+body; }
    }
    return { included, prompt, maxCards, maxChars };
  };
}
module.exports = { createCardRetriever, compatible, PREAMBLE };

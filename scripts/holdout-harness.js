'use strict';

function key(value) { return String(value || '').toLowerCase().replace(/\s+/g,' ').trim(); }
function assertNoLeakage(cases, { sources=[], cards=[] }={}) {
  const hay=sources.map(key);
  for(const row of cases) {
    const needles=[row.buildId,...(row.answerPhrases||[])].map(key).filter(n=>n.length>=6);
    if(needles.some(n=>hay.some(source=>source.includes(n))))throw new Error('Holdout answers appear in active code.');
    const target=(row.answerEntities||[]).map(key).filter(Boolean);
    if(target.length && cards.some(card=>target.every(n=>(card.layer2?.worksWith||[]).map(key).includes(n))))
      throw new Error('A holdout answer appears in the active card selection.');
  }
}
function maskCards(cases,cards) {
  return cards.filter(card=>!cases.some(row=>{
    const target=(row.answerEntities||[]).map(key).filter(Boolean);
    return target.length>0&&target.every(n=>(card.layer2?.worksWith||[]).map(key).includes(n));
  }));
}
function scoreHoldout(expected,result) {
  const wanted=new Set((expected?.answerEntities||[]).map(key).filter(Boolean));
  const guesses=new Set((result?.rankedEntities||[]).slice(0,5).map(key));
  const falseWeak=(result?.weakEntities||[]).filter(n=>(expected?.mustKeep||[]).map(key).includes(key(n))).length;
  return {recallAt5:wanted.size?[...wanted].filter(n=>guesses.has(n)).length/wanted.size:null,falseWeak};
}
async function runAblations(cases,{load,ablate,evaluate,sources=[],cards=[]}) {
  const filtered=maskCards(cases,cards);
  assertNoLeakage(cases,{sources,cards:filtered});
  const result=[];
  for(const [index,row] of cases.entries()){
    const input=await load(row);
    const probe=await ablate(input,row.remove);
    result.push({caseIndex:index,grade:scoreHoldout(row,await evaluate(probe,{cards:filtered,question:row.question}))});
  }
  return result;
}
function blindPackage(pairs,{flip=index=>index%2===1,redact=value=>String(value).replace(/\b(?:private|edition|public)\b|\bv?\d+\.\d+(?:\.\d+)?\b/gi,'[masked]')}={}) {
  const ballot=[], answerKey=[];
  for(const [i,pair] of pairs.entries()){
    const swap=flip(i);
    ballot.push({caseIndex:i,question:redact(pair.question),candidateA:redact(swap?pair.new:pair.old),candidateB:redact(swap?pair.old:pair.new)});
    answerKey.push({caseIndex:i,newCandidate:swap?'A':'B'});
  }
  return {ballot,answerKey};
}
module.exports={assertNoLeakage,maskCards,scoreHoldout,runAblations,blindPackage};

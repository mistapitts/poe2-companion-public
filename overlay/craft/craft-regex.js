'use strict';

function batchStashRegex(bases, expectedBases) {
  if(!Number.isFinite(expectedBases)||expectedBases<=10||!Array.isArray(bases))return [];
  const terms=[...new Set(bases.slice(0,40).filter(s=>typeof s==='string'&&s.length>0&&s.length<=120&&
    /^[\p{L}0-9 .'-]+$/u.test(s)).map(s=>s.toLowerCase().trim().replace(/[.*+?^\x24{}()|[\]\\]/g,'\\$&')))];
  const out=[];let acc=[];
  for(const term of terms){
    if(('^(?:'+[...acc,term].join('|')+')$').length>250){
      if(acc.length)out.push('^(?:'+acc.join('|')+')$');
      acc=[];
    }
    acc.push(term);
  }
  if(acc.length)out.push('^(?:'+acc.join('|')+')$');
  return out;
}
module.exports={batchStashRegex};

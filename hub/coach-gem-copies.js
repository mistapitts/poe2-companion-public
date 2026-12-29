'use strict';

// Two lists can describe the same sockets in different orders. Reserve all
// exact matches before using a less specific row for any remaining copy.
function mergeGemCopies(saved, incoming, nameKey, combine) {
  const rows=list=>(Array.isArray(list)?list:[]).map(g=>typeof g==='string'?{name:g}:g).filter(g=>g?.name);
  const left=rows(saved), right=rows(incoming);
  const used=new Set(), matches=new Map();
  const compatible=(a,b)=>nameKey(a.name)===nameKey(b.name) &&
    (a.isSupport==null || b.isSupport==null || a.isSupport===b.isSupport) &&
    (a.socketGroupIndex==null || b.socketGroupIndex==null || a.socketGroupIndex===b.socketGroupIndex);
  for (const prefer of [
    (a,b)=>a.gemIndex!=null && a.gemIndex===b.gemIndex,
    (a,b)=>a.level!=null && a.level===b.level && (a.quality ?? 0)===(b.quality ?? 0),
    ()=>true,
  ]) {
    left.forEach((gem,i)=>{
      if (matches.has(i)) return;
      const index=right.findIndex((other,j)=>!used.has(j) && compatible(gem,other) && prefer(gem,other));
      if (index<0) return;
      used.add(index);
      matches.set(i,index);
    });
  }
  return left.map((gem,i)=>matches.has(i)?combine(gem,right[matches.get(i)]):gem)
    .concat(right.filter((_,j)=>!used.has(j)));
}

module.exports={mergeGemCopies};

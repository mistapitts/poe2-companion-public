'use strict';

// Two lists can describe the same sockets in different orders. Reserve all
// exact matches before using a less specific row for any remaining copy.
function mergeGemCopies(saved, incoming, nameKey, combine) {
  const rows=list=>(Array.isArray(list)?list:[]).map(g=>typeof g==='string'?{name:g}:g).filter(g=>g?.name);
  const left=rows(saved), right=rows(incoming);
  const used=new Set(), matches=new Map();
  const sameGem=(a,b)=>nameKey(a.name)===nameKey(b.name) &&
    (a.isSupport==null || b.isSupport==null || a.isSupport===b.isSupport) &&
    (a.socketGroupIndex==null || b.socketGroupIndex==null || a.socketGroupIndex===b.socketGroupIndex);
  // Display names carry no enabled flag. They may describe a disabled
  // socket, but an explicitly enabled measurement cannot belong to it.
  const bare=gem=>Object.keys(gem).length===1 && gem.name;
  const compatible=(a,b)=>sameGem(a,b) &&
    ((a.enabled===false)===(b.enabled===false) || bare(a) || bare(b));
  const attributesMatch=(a,b)=>a.level!=null && a.level===b.level && (a.quality ?? 0)===(b.quality ?? 0);
  const sets=gem=>Array.isArray(gem.weaponSets) ? gem.weaponSets.map(Number).filter(set=>[1,2,3].includes(set)) :
    [1,2,3].includes(Number(gem.weaponSet)) ? [Number(gem.weaponSet)] : null;
  const sameSets=(a,b)=>{
    const x=sets(a), y=sets(b);
    return x && y && x.length===y.length && x.every(set=>y.includes(set));
  };
  const overlap=(a,b)=>sets(a)?.some(set=>sets(b)?.includes(set));
  // Repeated names can have identical level and quality. Resolve their
  // assignments before the positional fallback, keeping socket IDs primary.
  for (const prefer of [
    (a,b)=>a.gemIndex!=null && a.gemIndex===b.gemIndex,
    (a,b)=>attributesMatch(a,b) && sameSets(a,b),
    (a,b)=>attributesMatch(a,b) && overlap(a,b),
    attributesMatch,
    sameSets,
    overlap,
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
    .concat(right.filter((gem,j)=>{
      if (used.has(j)) return false;
      // A generic live row cannot turn a disabled saved socket back on.
      // Keep distinct additional sockets when the incoming list has more.
      const prior=left.filter(other=>sameGem(gem,other));
      return gem.enabled===false || !prior.some(other=>other.enabled===false) ||
        right.filter(other=>sameGem(gem,other)).length>prior.length;
    }));
}

module.exports={mergeGemCopies};

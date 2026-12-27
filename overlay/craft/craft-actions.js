'use strict';

const { FLOOR_DATA,key,fail,ID,LOCK,CRAFT,DESECRATE,MARK,UP,MG,MP,BLOOD } = require('./craft-rules');
const TITLES = {
  transmute:'Orb of Transmutation', augment:'Orb of Augmentation', regal:'Regal Orb',
  exalt:'Exalted Orb', alchemy:'Orb of Alchemy', chaos:'Chaos Orb', annul:'Orb of Annulment',
};
const sid = s => s === 0 ? 'Sinistral' : 'Dextral';
const omen = name => 'Omen of ' + name;
const bands = ['', 'Greater ', 'Perfect '];
const variantName = (material, grade) => grade + material;
const weapons = /^(?:bows?|crossbows?|spears?|quarterstaves|maces?|(?:one|two) hand (?:maces|swords)|swords?|daggers?|traps?|wands?|staves|sceptres?|talismans)$/i;
const jewellery = /^(?:rings|amulets)$/i;
const armour = /(?:armou?rs?|helmets|gloves|boots|shields|targes|bucklers|foci)/i;
const supportedGrade = (name, itemLevel, f) => itemLevel >= f && !(f === 0 && /Bloodstone of Sevira/i.test(name));
function catalystCount(level) {
  const points = [[1,1],[60,7],[75,10],[82,17],[100,25]];
  const i = points.findIndex(([l]) => level <= l);
  if (i<=0) return points[0][1];
  const [[x,y],[X,Y]] = points.slice(i-1,i+1);
  return Math.ceil(y+(Y-y)*(level-x)/(X-x));
}

function actionsFor(model, req, { coarse=false, fastStarter=false, prune=Infinity } = {}) {
  const banned = new Set((Array.isArray(req.bans) ? req.bans : []).map(key));
  const quotes = new Map(Object.entries(req.prices || {}).map(([name,q]) => [key(name),q]));
  const actions = [];
  function add(kind, name, { side=-1, omens=[], floor=0, items=[], check=[], ...extra } = {}) {
    const materials = [...(name ? [{ name, count:1 }] : []), ...omens.map(name=>({name,count:1})), ...items];
    if (!supportedGrade(name || '',model.itemLevel,floor) || materials.some(x=>banned.has(key(x.name))) ||
        banned.has(key(kind))) return;
    let thin=false, cost=0;
    for (const m of materials) {
      const raw = quotes.get(key(m.name));
      const q = typeof raw === 'number' ? { buy:raw } : raw;
      const price = q?.buy ?? q?.buyPrice ?? q?.exalted ?? q?.price;
      if (!Number.isFinite(price) || price < 0 || price > 1e9 || q?.unavailable === true) return;
      thin ||= q.thin === true || (Number.isFinite(q.units) && q.units<20);
      cost += price*m.count;
    }
    if (cost > prune) return;
    actions.push({ kind, name, side, omens, items, floor, cost, check, thin, materials, ...extra,
      id:[kind,name,side,...omens,...items.map(x=>x.name)].join('|') });
  }
  for (const [i,band] of bands.entries()) {
    for (const kind of ['transmute','augment','regal','exalt','chaos']) {
      const base = TITLES[kind], name = variantName(base,band);
      const floor = i ? FLOOR_DATA.floors[base]?.[band.trim().toLowerCase()] : 0;
      if (!Number.isFinite(floor)) continue;
      add(kind,name,{floor});
      if (kind === 'exalt') for (const side of [-1,0,1]) for (const count of [1,2]) {
        if (side<0 && count===1) continue;
        if (fastStarter && side>=0) continue;
        const addOmens = [...(count===2?[omen('Greater Exaltation')]:[]),...(side>=0?[omen(sid(side)+' Exaltation')]:[])];
        add(kind,name,{floor,side,count,omens:addOmens,check:count===2?['U17']:[]});
      }
      if (!fastStarter && kind === 'exalt' && jewellery.test(model.base?.cls || '')) {
        // Only generate Catalysing Exaltation for tags that boost at least one goal modifier.
        for (const spec of model.catalystRules) {
          if (!spec?.tag || !spec.material || !Number.isFinite(spec.multiplierAt20) || spec.multiplierAt20 <= 1 || spec.multiplierAt20 > 10) continue;
          if (!model.rows.some(r => r && r.goal >= 0 && r.tags?.includes(spec.tag))) continue;
          for (const side of [-1,0,1]) add(kind,name,{floor,side,tag:spec.tag,mult:spec.multiplierAt20,
            omens:[omen('Catalysing Exaltation'),...(side>=0?[omen(sid(side)+' Exaltation')]:[])],
            items:[{name:spec.material,count:catalystCount(model.itemLevel)}],check:['U1']});
        }
      }
      if (!fastStarter && kind==='chaos') for (const side of [-1,0,1]) for (const whittle of [false,true]) {
        if (side<0 && !whittle) continue;
        add(kind,name,{floor,side,whittle,omens:[...(whittle?[omen('Whittling')]:[]),...(side>=0?[omen(sid(side)+' Erasure')]:[])],
          check:whittle?['U16']:[]});
      }
    }
  }
  add('alchemy',TITLES.alchemy,{check:['U10','U11']});
  add('annul',TITLES.annul);
  for (const side of [0,1]) add('annul',TITLES.annul,{ side, omens:[omen(sid(side)+' Annulment')] });
  add('annul',TITLES.annul,{ light:true, omens:[omen('Light')] });
  for (const spec of model.materialRules) {
    if (model.compact && spec.row.goal < 0) continue;
    const simple = ['lesser','normal','greater'].includes(spec.grade);
    add(simple?'essence-add':'essence-swap',spec.material,{ guarantee:spec.row.index,fractured:spec.fractured,check:['U9','U29'] });
    if (!simple && !fastStarter) for (const side of [0,1]) add('essence-swap',spec.material,{
      guarantee:spec.row.index,side,fractured:spec.fractured,omens:[omen(sid(side)+' Crystallisation')],check:['U29']});
  }
  const cls = model.base?.cls || '';
  const bone = /quivers/i.test(cls)||weapons.test(cls) ? 'Jawbone' : armour.test(cls) ? 'Rib' :
    jewellery.test(cls)||/belts/i.test(cls) ? 'Collarbone' : /jewels/i.test(cls)?'Cranium':null;
  if (!fastStarter && bone && model.revealRows.some(x=>x.length)) {
    // Under U5 (assume: false), all eligible bone grades share identical reveal transitions; keep only the cheapest grade.
    const grades = (bone==='Cranium'?['Preserved']:['Gnawed','Preserved','Ancient'])
      .filter(g => !((g==='Gnawed' && model.itemLevel>64) || (g==='Ancient' && model.itemLevel<40)));
    const pricedGrades = grades.map(g => {
      const name = g + ' ' + bone;
      if (banned.has(key(name))) return null;
      const raw = quotes.get(key(name));
      const q = typeof raw === 'number' ? { buy:raw } : raw;
      const price = q?.buy ?? q?.buyPrice ?? q?.exalted ?? q?.price;
      return (Number.isFinite(price) && price >= 0 && price <= 1e9 && q?.unavailable !== true) ? { grade: g, name, price } : null;
    }).filter(Boolean).sort((a,b)=>a.price-b.price);
    const chosen = pricedGrades[0];
    if (chosen) {
      const grade = chosen.grade;
      for (const side of [-1,0,1]) {
        const omens=side>=0?[omen(sid(side)+' Necromancy')]:[];
        add('bone',chosen.name,{side,omens,check:['U7',...(grade==='Ancient'?['U5']:[])]});
        if (jewellery.test(cls)||weapons.test(cls)) for (const [lord,label] of [['ulaman','the Sovereign'],['amanamu','the Liege'],['kurgal','the Blackblooded']]) {
          for (const target of (side<0?[0,1]:[side])) if (model.revealRows[target].some(v=>v.kind===lord&&v.row.goal>=0)) {
            add('bone',chosen.name,{side:target,omens:[omen(sid(target)+' Necromancy'),omen(label)],lord,check:['U3']});
          }
        }
      }
    }
    add('reveal',null,{ check:['U3','U4'], where:'the Well of Souls' });
    add('reveal',null,{ echo:true, omens:[omen('Abyssal Echoes')],check:['U3','U4','U6'],where:'the Well of Souls' });
  }
  if (!coarse) {
    add('fracture','Fracturing Orb',{check:['U12']});
    const group = weapons.test(cls)||/quivers/i.test(cls)?0 : armour.test(cls)||/belts/i.test(cls)?1 : jewellery.test(cls)?2 : -1;
    const marks = [['Crimson Iron','Scarlet Hide','Vermilion Gold'],['Sanguine Iron','Incurable Hide','Auric Gold'],
      ['Sovereign Iron','Undying Hide','Eternal Gold'],['Sanguar Resin','Sanguar Thread','Sanguar Oil']];
    if (group>=0) for (const [i,flag] of [0,MG,MP,UP].entries()) {
      if (i===0&&model.itemLevel>64) continue;
      if (i===3&&model.itemLevel>35) continue;
      add('mark',marks[i][group],{flag,floor:[0,35,50,0][i],check:['U13','U15']});
    }
    if (/jewels/i.test(cls)) add('mark','Raw Bloodstone',{flag:0,check:['U13','U15']});
    // Blueprint §1.6 Rule 4: only offer a Bloodvial when at least one verified Bloodforged suffix matches a goal.
    for (const spec of (model.bloodforgedRules || [])) {
      if (model.itemLevel >= 65 && spec.rows.some(r => r.goal >= 0)) {
        add('mark', spec.vial, { side: 1, flag: BLOOD, bloodCode: spec.code, check: ['U14'] });
      }
    }
    add('forge',null,{where:"Varric's bench in Clearfell",check:['U13','U15']});
  } else if (req?.item?.mods?.some(m => m.mark)) {
    add('forge',null,{where:"Varric's bench in Clearfell",check:['U13','U15']});
  }
  return actions;
}

module.exports = { actionsFor, catalystCount, TITLES };

const { hitMask,countBits } = require('./craft-rules');
const LORD_BITS = { ulaman:1<<24, amanamu:1<<25, kurgal:1<<26 };
const VIAL_MASK = 7 << 27;

function transition(model, state, a, emit, { value, tick=()=>{}, exact=false } = {}) {
  const extraFlag = state.rarity & 8;
  const rarity = state.rarity & 7;
  const { slots } = state;
  const activeLimits = (model.hasExtraLimits && !extraFlag) ? model.baseLimits : model.limits;
  const caps = rarity === 1 ? [1,1] : activeLimits;
  const rowFor = slot=>model.rows[slot & ID];
  const room = (mods,side,limits)=>mods.filter(code=>rowFor(code).side===side).length < limits[side];
  const blocked = (mods,family)=>mods.some(code=>!(code & MARK) && rowFor(code).family===family);
  const removable = (side=-1)=>slots.map((slot,i)=>[slot,i])
    .filter(([slot])=>!(slot&LOCK) && (side<0||rowFor(slot).side===side));
  const without = (mods,i)=>mods.filter((_,j)=>i!==j);
  const send = (r,mods,p)=>{ if (p>0) { tick(); emit({rarity:r|extraFlag,slots:model.canonical(mods)},p); } };
  const canAdd = (mods,r,side,count=1,customLimit=null) => {
    const limit = customLimit || (r===1?[1,1]:activeLimits);
    const roomSide = s=>limit[s]-mods.filter(code=>rowFor(code).side===s).length;
    return side<0?roomSide(0)+roomSide(1)>=count:roomSide(side)>=count;
  };
  const rollPool = (mods,r,side,floor,useExact=exact,customLimit=null) => (model.floors.get(floor)||[]).filter(row=>{
    if ((side>=0&&row.side!==side) || !canAdd(mods,r,row.side,1,customLimit)) return false;
    if (blocked(mods,row.family)) return false;
    const rep = !useExact && model.compact ? model.rows[model.collapse.get(row.index)||row.index] : null;
    if (rep && rep.flexCount > 1) return true;
    if (rep && !rep.junk && blocked(mods,rep.family)) return false;
    return true;
  });
  const weight = row => row.weight * (a.tag && row.tags?.includes(a.tag) ? a.mult : 1);
  let impossible=false;
  const oneDraw = (r,mods,side,useExact=exact,customLimit=null) => {
    if (!useExact && model.compact) {
      const bucketList = model.compactFloors?.get(a.floor);
      if (!bucketList || !bucketList.length) return null;
      const limit = customLimit || (r === 1 ? [1, 1] : activeLimits);
      let pre = 0, suf = 0, junk0 = 0, junk1 = 0;
      for (let i = 0; i < mods.length; i += 1) {
        const code = mods[i];
        const rr = model.rows[code & ID];
        if (rr.side === 0) pre += 1; else suf += 1;
        if (!(code & MARK) && rr.junk) {
          if (rr.side === 0) junk0 += 1; else junk1 += 1;
        }
      }
      const room0 = pre < limit[0], room1 = suf < limit[1];
      if ((side === 0 && !room0) || (side === 1 && !room1) || (side < 0 && !room0 && !room1)) return null;
      const out = [];
      let total = 0;
      for (let i = 0; i < bucketList.length; i += 1) {
        const b = bucketList[i];
        const rep = b.rep;
        if (side >= 0 && rep.side !== side) continue;
        if (rep.side === 0 ? !room0 : !room1) continue;
        let remaining = 1;
        if (rep.junk) {
          const used = rep.side === 0 ? junk0 : junk1;
          remaining = Math.max(0, 1 - used / Math.max(1, model.junkFamilyCount[rep.side]));
        } else if (rep.flexCount > 1) {
          let used = 0;
          for (let j = 0; j < mods.length; j += 1) {
            if (!(mods[j] & MARK) && model.rows[mods[j] & ID].family === rep.family) used += 1;
          }
          remaining = Math.max(0, 1 - used / rep.flexCount);
        } else {
          let hit = false;
          for (let j = 0; j < mods.length; j += 1) {
            if (!(mods[j] & MARK) && model.rows[mods[j] & ID].family === rep.family) { hit = true; break; }
          }
          if (hit) continue;
        }
        if (remaining <= 0) continue;
        const tagged = a.tag && b.tagWeights ? (b.tagWeights.get(a.tag) || 0) : 0;
        const w = (b.baseWeight + tagged * ((a.mult || 1) - 1)) * remaining;
        if (w > 0) { out.push([b.idx, w]); total += w; }
      }
      return total > 0 ? { grouped: out, total } : null;
    }
    const eligible=rollPool(mods,r,side,a.floor,useExact,customLimit);
    if (!eligible.length) return null;
    const grouped=new Map();
    for(const row of eligible) {
      const idx=useExact?row.index:(model.collapse.get(row.index)||row.index);
      const w=weight(row);
      if(w>0)grouped.set(idx,(grouped.get(idx)||0)+w);
    }
    const total=[...grouped.values()].reduce((sum,w)=>sum+w,0);
    if(!total) return null;
    return { grouped, total };
  };
  // Compact after every draw, not only at the final emit. For an exact
  // pasted item the first draw still excludes its actual occupied families.
  // Later draws use the same grouped assumptions as the solved policy.
  const layers = (r,mods,side,left,p,useExact,customLimit=null) => {
    let layer = new Map([['', { mods, p }]]);
    for (let step = 0; step < left; step++) {
      const nextLayer = new Map();
      for (const entry of layer.values()) {
        tick();
        const d = oneDraw(r,entry.mods,side,useExact && (!model.compact || step===0),customLimit);
        if (!d) return null;
        for (const [index,w] of d.grouped) {
          const cand=model.canonical([...entry.mods,index]);
          const k=cand.join(',');
          const prev=nextLayer.get(k);
          const mass=entry.p*w/d.total;
          if(prev)prev.p+=mass;
          else {
            if(nextLayer.size>=8192)fail(exact?'REPLAN_REQUIRED':'OVER_BUDGET',
              'This currency has too many possible results for a reliable plan. Try fewer goals.');
            nextLayer.set(k,{mods:cand,p:mass});
          }
        }
      }
      layer=nextLayer;
    }
    return layer;
  };
  const rolls = (r,mods,side,left,p)=>{
    if (left === 1) {
      tick();
      const d = oneDraw(r,mods,side);
      if (!d) { impossible=true; return; }
      for (const [index,w] of d.grouped) send(r,[...mods,index],p*w/d.total);
      return;
    }
    const layer=layers(r,mods,side,left,p,exact);
    if(!layer){impossible=true;return;}
    for(const entry of layer.values())send(r,entry.mods,entry.p);
  };
  const fixedAdd = (mods,r,p) => send(r,[...mods,a.guarantee|CRAFT|(a.fractured?LOCK:0)],p);
  const hasLock=slots.some(code=>code&LOCK);
  const hasMark=slots.some(code=>code&MARK);
  const desecrated=slots.filter(code=>code&DESECRATE);
  const active = a.kind;
  // Once a Forgemark/Bloodmark is placed on an item, only bench forging is optimal (multi-mark pasted items may annul).
  if (hasMark && active !== 'forge' && !(active === 'annul' && slots.filter(s=>s&MARK).length > 1)) return false;
  if (active==='transmute' && rarity===0) rolls(1,[],-1,1,1);
  else if (active==='augment' && rarity===1) rolls(1,slots,-1,1,1);
  else if (active==='regal' && rarity===1) rolls(2,slots,-1,1,1);
  else if (active==='exalt' && rarity===2 && canAdd(slots,2,a.side,a.count||1)) rolls(2,slots,a.side,a.count||1,1);
  else if (active==='alchemy' && rarity<2 && !hasLock && !hasMark && !desecrated.length) {
    const cacheKey = '_alchemyDist_' + activeLimits[0] + '_' + activeLimits[1];
    if (!Object.hasOwn(model,cacheKey)) {
      const layer=layers(2,[],-1,4,1,false,activeLimits);
      model[cacheKey]=layer?[...layer.values()].map(x=>[x.mods,x.p]):null;
    }
    if (!model[cacheKey]) impossible=true;
    else for (const [m,prob] of model[cacheKey]) send(2,m,prob);
  }
  else if (active==='chaos' && rarity===2 && (!a.whittle||!hasMark)) {
    let candidates=removable(a.side);
    if (a.whittle && candidates.length>1) {
      const lowest=Math.min(...candidates.map(([slot])=>rowFor(slot).level));
      candidates=candidates.filter(([slot])=>rowFor(slot).level===lowest);
    }
    for (const [,i] of candidates) rolls(2,without(slots,i),-1,1,1/candidates.length);
  } else if (active==='annul' && rarity>0) {
    const candidates=removable(a.side).filter(([slot])=>!a.light||(slot&DESECRATE));
    for (const [,i] of candidates) send(rarity,without(slots,i),1/candidates.length);
  } else if (active==='essence-add'||active==='essence-swap') {
    const target=model.rows[a.guarantee];
    if (!target || blocked(slots,target.family) || slots.some(s=>s&CRAFT) ||
        (a.fractured&&(hasLock||hasMark))) return false;
    if (active==='essence-add'&&rarity===1&&room(slots,target.side,activeLimits)) fixedAdd(slots,2,1);
    if (active==='essence-swap'&&rarity===2) {
      const targetFull=!room(slots,target.side,activeLimits);
      if (targetFull&&a.side>=0&&a.side!==target.side) return false;
      const candidates=removable(targetFull?target.side:a.side);
      for (const [,i] of candidates) fixedAdd(without(slots,i),2,1/candidates.length);
    }
  } else if (active==='fracture'&&rarity===2&&!hasLock&&!hasMark&&hitMask(model,slots)) {
    const candidates=removable().filter(([slot])=>!(slot&DESECRATE));
    if (candidates.length>=4) for (const [,i] of candidates) send(2,slots.map((s,j)=>j===i?s|LOCK:s),1/candidates.length);
  } else if (active==='mark' && rarity>0 && !hasLock && !hasMark && (!a.flag || !(a.flag&BLOOD) || !slots.some(s=>s&BLOOD))) {
    const hasNext = r => !r.virtual && !r.abstract && r.level<=35 &&
      model.rows.some(o=>o&&!o.virtual&&!o.abstract&&o.family===r.family&&o.side===r.side&&o.level>r.level&&o.level<=model.itemLevel);
    const isUsefulUp = slot => (!model.compact || !model.collapse.has(slot&ID)) && hasNext(rowFor(slot));
    const isCandidateUp = slot => {
      const r = rowFor(slot);
      return isUsefulUp(slot) || r.abstract || (model.compact && model.collapse.has(slot&ID) && hasNext(r));
    };
    let candidates=removable(a.side).filter(([slot])=>!(slot&MARK));
    if (a.flag&UP) {
      if (!candidates.some(([slot])=>isUsefulUp(slot))) return false;
      candidates=candidates.filter(([slot])=>isCandidateUp(slot));
    }
    for (const [slot,i] of candidates) {
      // A mark frees the original crafted and desecrated slots immediately.
      let marked=(slot&ID)|MARK|a.flag;
      if (a.flag&BLOOD) marked|=(a.bloodCode||0);
      send(rarity,[...without(slots,i),marked],1/candidates.length);
    }
  } else if (active==='forge' && rarity>0 && !hasLock && hasMark) {
    const marks=slots.map((s,i)=>[s,i]).filter(([s])=>s&MARK);
    // A verified rule for which marks survive a multi-mark bench use is needed before pricing that state.
    if (marks.length!==1) return false;
    const [[slot,i]]=marks, side=rowFor(slot).side, rest=without(slots,i);
    let eligible=rollPool(rest,rarity,side,slot&MP?50:slot&MG?35:0);
    if (slot&UP) {
      const r=rowFor(slot);
      if (r.abstract) { send(rarity,[...rest,(slot&ID)|LOCK],1); return true; }
      const better=model.rows.filter(o=>o&&!o.virtual&&!o.abstract&&o.family===r.family&&o.side===side&&o.level>r.level&&o.level<=model.itemLevel);
      if (!better.length) return false;
      const next=Math.min(...better.map(row=>row.level));
      eligible=better.filter(row=>row.level===next);
    } else if (slot&BLOOD) {
      const spec=(model.bloodforgedRules||[]).find(r=>r.code===(slot&VIAL_MASK));
      eligible=spec?spec.rows.filter(r=>!blocked(rest,r.family)):[];
    }
    const total=eligible.reduce((n,row)=>n+weight(row),0);
    if (!total) return false;
    for (const row of eligible) send(rarity,[...rest,row.index|LOCK],weight(row)/total);
  } else if (active==='bone'&&rarity===2&&!desecrated.length) {
    let possible=[0,1].filter(side=>(a.side<0||a.side===side)&&model.revealRows[side].length);
    const open=possible.filter(side=>room(slots,side,caps));
    if (open.length) possible=open;
    for (const side of possible) {
      const code=model.hidden[side]|(LORD_BITS[a.lord]||0);
      if (room(slots,side,caps)) send(2,[...slots,code],1/possible.length);
      else {
        const candidates=removable(side);
        if (!candidates.length) { impossible=true; continue; }
        for (const [,i] of candidates) send(2,[...without(slots,i),code],1/possible.length/candidates.length);
      }
    }
  } else if (active==='reveal'&&rarity===2) {
    const candidate=slots.findIndex(code=>(code&DESECRATE)&&rowFor(code).virtual);
    if (candidate<0) return false;
    const code=slots[candidate],rest=without(slots,candidate);
    const lord=Object.keys(LORD_BITS).find(k=>code&LORD_BITS[k]);
    const eligible=model.revealRows[rowFor(code).side].filter(x=>!blocked(rest,x.row.family)&&(!lord||x.kind===lord));
    if (!eligible.length) return false;
    const grouped=new Map();
    for (const x of eligible) {
      const next={rarity:rarity|extraFlag,slots:model.canonical([...rest,x.row.index|DESECRATE])};
      const k=next.slots.join(',');
      const prev=grouped.get(k);
      if (prev) prev.w+=x.row.weight;
      else grouped.set(k,{next,w:x.row.weight,v:value?value(next):-countBits(hitMask(model,next.slots))});
    }
    const options=[...grouped.values()].sort((a,b)=>b.v-a.v);
    const total=options.reduce((n,x)=>n+x.w,0);
    if (!total) return false;
    let p=0;
    for (const x of options) { const q=p+x.w/total;x.p=q**3-p**3;p=q; }
    const reroll = options.reduce((n,x)=>n+x.p*x.v,0);
    const redo = a.echo ? options.reduce((p,x)=> p +(x.v>reroll?x.p:0),0) : 0;
    for (const x of options) send(rarity,x.next.slots,x.p*((a.echo&&x.v>reroll?0:1)+redo));
  }
  return !impossible;
}

function whittleProof(model,state,action) {
  if (!action.whittle || state.slots.some(code=>(code&MARK)||((code&DESECRATE)&&model.rows[code&ID].virtual))) return null;
  const candidates=state.slots.filter(s=>!(s&LOCK)&&(action.side<0||model.rows[s&ID].side===action.side));
  if (!candidates.length) return null;
  const lowest=Math.min(...candidates.map(s=>model.rows[s&ID].level));
  const tied=candidates.filter(s=>model.rows[s&ID].level===lowest).map(s=>model.rows[s&ID]);
  return { certainty:tied.length===1&&tied[0].goal<0, modifiers:tied.map(r=>r.name), each:1/tied.length };
}

Object.assign(module.exports,{transition,whittleProof});

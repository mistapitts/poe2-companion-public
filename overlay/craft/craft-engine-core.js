'use strict';

const { performance } = require('node:perf_hooks');
const { buildModel,rootState,hitMask,countBits,fail,number,LOCK,MARK,DESECRATE,BLOOD,UP,ID }=require('./craft-rules');
const { actionsFor,transition,whittleProof }=require('./craft-actions');

const MEMORY_LIMIT=150*1024*1024;
const DEFAULT_STATES=220000;
const MARGIN=12*1024*1024;
const RESET=-1, FINISHED=-2, BUY=-3, UNSET=-4;
const EPS=1e-10;

class StateTable {
  constructor(max, slots) {
    this.max=max; this.width=slots+1; this.size=0;
    const maxHashCap=2**Math.ceil(Math.log2(Math.max(8,max*2)));
    if (max*(this.width*4+48)+maxHashCap*4+MARGIN >= MEMORY_LIMIT) fail('OVER_BUDGET','Try dropping or loosening one goal.');
    this.cap=Math.min(max, 2048);
    const hashCap=2**Math.ceil(Math.log2(Math.max(8,this.cap*2)));
    this.data=new Int32Array(this.cap*this.width);
    this.hash=new Int32Array(hashCap);
  }
  grow() {
    const nextCap=Math.min(this.max, this.cap*2);
    if (nextCap<=this.cap) fail('OVER_BUDGET','This plan has too many possible items. Drop or loosen one goal.');
    const nextHashCap=2**Math.ceil(Math.log2(Math.max(8,nextCap*2)));
    if (nextCap*(this.width*4+48)+nextHashCap*4+MARGIN >= MEMORY_LIMIT) fail('OVER_BUDGET','Try dropping or loosening one goal.');
    const nextData=new Int32Array(nextCap*this.width);
    nextData.set(this.data);
    const nextHash=new Int32Array(nextHashCap);
    const mask=nextHashCap-1;
    for (let i=0;i<this.size;i++) {
      const off=i*this.width;
      let digest=(this.data[off]+23)|0;
      for (let n=1;n<this.width && this.data[off+n];n++) digest=Math.imul(digest^this.data[off+n], 0x01000193);
      let bucket=digest&mask;
      while (nextHash[bucket]!==0) bucket=(bucket+1)&mask;
      nextHash[bucket]=i+1;
    }
    this.cap=nextCap; this.data=nextData; this.hash=nextHash;
  }
  idOf({ rarity,slots }, insert=false) {
    if (insert && this.size>=this.cap) this.grow();
    let digest=(rarity+23)|0;
    for (const slot of slots) digest=Math.imul(digest^slot, 0x01000193);
    let bucket=digest&(this.hash.length-1);
    for (;;bucket=(bucket+1)&(this.hash.length-1)) {
      const id=this.hash[bucket]-1;
      if(id===-1) {
        if(!insert) return -1;
        if(this.size>=this.max) fail('OVER_BUDGET','This plan has too many possible items. Drop or loosen one goal.');
        const i=this.size++, off=i*this.width;
        this.data[off]=rarity;
        this.data.set(slots,off+1);this.hash[bucket]=i+1;
        return i;
      }
      const off=id*this.width;
      if(this.data[off]===rarity && slots.every((n,i)=>this.data[off+i+1]===n) &&
          (slots.length===this.width-1||this.data[off+slots.length+1]===0)) return id;
    }
  }
  get(id) {
    const off=id*this.width, slots=[];
    for(let n=1;n<this.width && this.data[off+n];n++) slots.push(this.data[off+n]);
    return { rarity:this.data[off], slots };
  }
}

function makeBudget({ slim=false, check=()=>{}, maxWork=slim?18e6:90e6, maxMs=slim?20000:115000, rss }={}) {
  const startRss = process.memoryUsage().rss;
  const measureMem = typeof rss === 'function'
    ? rss
    : () => {
        const u = process.memoryUsage();
        const deltaRss = Math.max(0, u.rss - startRss);
        return Math.max(u.heapUsed + u.external, deltaRss + 40 * 1024 * 1024);
      };
  const start=performance.now();
  let work=0,peak=0, paused=0;
  const tick=()=>{
    if(++work % 512!==0) return;
    paused+=Number(check())||0;
    peak=Math.max(peak,measureMem());
    if(peak>=MEMORY_LIMIT-MARGIN || work>maxWork || performance.now()-start-paused>maxMs) {
      fail('OVER_BUDGET','Try dropping or loosening one goal to get a reliable plan.');
    }
  };
  tick.stats=()=>({ work,ms:performance.now()-start-paused,peakRss:Math.max(peak,measureMem()) });
  return tick;
}

function createProblem(request, options={}) {
  const model=buildModel(request,options);
  const root=rootState(model, request.item);
  if (root.slots.some(s => (s & MARK) && (s & UP) && model.rows[s & ID]?.virtual)) {
    fail('UNVERIFIED_ITEM', 'Paste the item before applying an Upgrading Forgemark so the original modifier tier is known.');
  }
  const base=number(request.basePrice,0,1e9,'the cost of one base');
  const buy=request.finishedPrice==null ? Infinity : number(request.finishedPrice,0,1e9,'the finished price');
  const cap=request.budget==null ? Infinity : number(request.budget,0,1e12,'the crafting budget');
  const clicked=request.preferFewerClicks===true?Math.max(0.01,base*0.005):0;
  const sales=new Map();
  for(const sale of Array.isArray(request.saleValues)?request.saleValues.slice(0,64):[]) {
    if(!sale || sale.confidence==='red' || !Number.isInteger(sale.mask) || sale.mask<1 || sale.mask>63) continue;
    const net=sale.fastSell;
    if(Number.isFinite(net)&&net>0) sales.set(sale.mask,Math.min(net,Math.max(0,base-0.0001)));
  }
  const wanted=(1<<model.goals.length)-1;
  const done=s=>hitMask(model,s.slots)===wanted;
  const terminal=done(root);
  const states=new StateTable(terminal?2:Math.min(options.maxStates || DEFAULT_STATES,options.slim?65000:DEFAULT_STATES),model.limits[0]+model.limits[1]);
  const white=states.idOf({rarity:0,slots:[]},true), start=states.idOf({rarity:root.rarity,slots:model.canonical(root.slots)},true);
  const actions=terminal?[]:actionsFor(model,request,options);
  const tick=options.tick||makeBudget(options);
  const resetCost=s=>base+clicked-(sales.get(hitMask(model,s.slots))||0);
  const visit=(s,a,cb,value,exact=false)=>{
    let sum=0;
    const legal=transition(model,s,a,(next,p)=>{sum+=p;cb(next,p);},{value,tick,exact});
    return legal&&Math.abs(sum-1)<1e-8;
  };
  const hasWhiteOpener = actions.some(a => a.kind === 'transmute' || a.kind === 'alchemy');
  for(let idx=0;!terminal&&idx<states.size;idx++) {
    tick();
    const s=states.get(idx);
    if(done(s)) continue;
    const hMask = hitMask(model, s.slots);
    const hasMark = s.slots.some(c => c & MARK);
    for(const action of actions) {
      if(hasMark && action.kind !== 'forge' && !(action.kind === 'annul' && s.slots.filter(c=>c&MARK).length > 1)) continue;
      if(hasWhiteOpener && idx !== start && action.kind === 'mark' && !(action.flag & (BLOOD | UP)) &&
          (s.rarity & 7) === 2 && hMask === 0) continue;
      tick();
      visit(s,action,next=>states.idOf(next,true));
    }
  }
  return { request,model,root,base,buy,cap,clicked,states,white,start,actions,tick,done,resetCost,visit,wanted,terminal };
}

// Compact flat-CSR edge cache and flat typed-array Gauss-Seidel policy evaluation.
function solvePolicy(problem,{ maxRounds=100, evaluatePasses=6000, warmPolicy }={}) {
  const { states,white,start,buy,base,actions,tick,done,resetCost,visit,clicked }=problem;
  const n=states.size,m=actions.length,order=new Int32Array(n),policy=new Int32Array(n),rank=new Int32Array(n);
  const a=new Float64Array(n),b=new Float64Array(n),values=new Float64Array(n);
  policy.fill(UNSET);
  let front=0,back=n-1;
  for(let i=0;i<n;i++) {
    const s=states.get(i);
    if(s.slots.some(code=>code&LOCK)) order[front++]=i; else order[back--]=i;
    if(done(s)){ rank[i]=1; policy[i]=FINISHED; }
    else if(Number.isFinite(buy)){ rank[i]=1;policy[i]=BUY; }
  }
  const plainExaltByFloor = new Map();
  for(let j=0;j<m;j++) {
    const a=actions[j];
    if(a.kind==='exalt' && a.side===-1 && (a.count||1)===1 && !a.tag) plainExaltByFloor.set(a.floor||0, j);
  }
  const useFlatIndex = n * m <= 3500000;
  const slotOf = useFlatIndex ? new Int32Array(n * m).fill(-2) : null;
  const SLOT_CAP=Math.min(360000, Math.max(512, n*m));
  const EDGE_CAP=Math.min(1750000, Math.max(4096, SLOT_CAP*5));
  const cTo=new Int32Array(EDGE_CAP), cProb=new Float64Array(EDGE_CAP);
  const cOff=new Int32Array(SLOT_CAP), cLen=new Int32Array(SLOT_CAP), cInv=new Float64Array(SLOT_CAP);
  const cMap=useFlatIndex ? null : new Map();
  let cSlots=0, cEdges=0;
  const actionKindCode = new Int8Array(m);
  const KIND_CODES = { transmute:1, augment:2, regal:3, 'essence-add':4, alchemy:5, exalt:6, chaos:7, annul:8, 'essence-swap':9, bone:10, reveal:11, fracture:12, mark:13, forge:14 };
  for(let j=0;j<m;j++) actionKindCode[j]=KIND_CODES[actions[j].kind]||0;
  const stFlags = new Uint8Array(n); // bit0:hasMark bit1:hasLock bit2:hasDesec bit3:hasHidden bit4:rarity0 bit5:rarity1 bit6:rarity2 bit7:multiMark
  for(let i=0;i<n;i++) {
    const s=states.get(i), sl=s.slots, r=s.rarity&7;
    let f=r===0?16:r===1?32:64, marks=0;
    for(let k=0;k<sl.length;k++){
      const c=sl[k];
      if(c&MARK){ f|=1; marks++; }
      if(c&LOCK) f|=2;
      if(c&DESECRATE){ f|=4; if(problem.model.rows[c&ID]?.virtual) f|=8; }
    }
    if(marks>1) f|=128;
    stFlags[i]=f;
  }
  function actionMaybeLegal(i, j) {
    const f=stFlags[i], kc=actionKindCode[j];
    if(f&1) return kc===14 || (kc===8 && (f&128)!==0);
    if(kc===14) return false;
    if(kc===1) return (f&16)!==0;
    if(kc===2||kc===3||kc===4) return (f&32)!==0;
    if(kc===5) return (f&64)===0 && (f&7)===0;
    if(kc===6||kc===7||kc===9) return (f&64)!==0;
    if(kc===10) return (f&64)!==0 && (f&4)===0;
    if(kc===11) return (f&64)!==0 && (f&8)!==0;
    if(kc===12) return (f&64)!==0 && (f&2)===0;
    if(kc===13) return (f&16)===0 && (f&2)===0;
    if(kc===8) return (f&16)===0;
    return true;
  }
  function getActionSlot(i,j,scoreFn) {
    if(!actionMaybeLegal(i,j)) return -1;
    const act=actions[j];
    const cacheable=act.kind!=='reveal' && !(act.kind==='chaos' && plainExaltByFloor.has(act.floor||0));
    const key=cacheable?(i*m+j):-1;
    if(cacheable) {
      if(slotOf) {
        const cached = slotOf[key];
        if(cached !== -2) return cached;
      } else if(cMap.has(key)) {
        return cMap.get(key);
      }
    }
    const s=states.get(i), dest=new Map();
    let stay=0, invalid=false;
    const legal=visit(s,act,(next,p)=>{
      const k=states.idOf(next);
      if(k<0){invalid=true;return;}
      if(k===i) stay+=p;
      else dest.set(k,(dest.get(k)||0)+p);
    },scoreFn);
    if(!legal||invalid||stay>=1-EPS) {
      if(cacheable) {
        if(slotOf) slotOf[key] = -1;
        else if(cSlots<SLOT_CAP){ const sl=cSlots++; cLen[sl]=-1; cMap.set(key,sl); return sl; }
      }
      return -1;
    }
    const sz=dest.size, invStay=1/(1-stay);
    if(cacheable&&cSlots<SLOT_CAP&&cEdges+sz<=EDGE_CAP) {
      const sl=cSlots++; cOff[sl]=cEdges; cLen[sl]=sz; cInv[sl]=invStay;
      for(const [k,p] of dest){ cTo[cEdges]=k; cProb[cEdges]=p; cEdges++; }
      if(slotOf) slotOf[key] = sl;
      else cMap.set(key,sl);
      return sl;
    }
    return { cost:act.cost+clicked, invStay, dest };
  }
  function sums(i,j, read, safeMask=null) {
    const act=actions[j];
    const score = next => { const k=states.idOf(next); return k>=0?values[k]:Infinity; };
    const sl=getActionSlot(i,j,score);
    if(sl===-1) return null;
    let A=0,B=0;
    if(typeof sl==='number') {
      const len=cLen[sl];
      if(len<0) return null;
      const off=cOff[sl], end=off+len;
      for(let idx=off;idx<end;idx++) {
        const k=cTo[idx];
        if(safeMask&&!safeMask[k]) return null;
        const [x,y]=read(k);
        A+=cProb[idx]*x; B+=cProb[idx]*y;
      }
      if(!Number.isFinite(A)) return null;
      const inv=cInv[sl];
      return [(act.cost+clicked+A)*inv,B*inv];
    }
    for(const [k,p] of sl.dest) {
      if(safeMask&&!safeMask[k]) return null;
      const [x,y]=read(k);
      A+=p*x; B+=p*y;
    }
    if(!Number.isFinite(A)) return null;
    return [(sl.cost+A)*sl.invStay,B*sl.invStay];
  }
  // Pass 1: mark states with a positive-probability path to a finish (used when white-base reset exists).
  for(let pass=1;pass<=32;pass++) {
    let changed=false;
    for(const i of order) {
      tick();
      if(rank[i])continue;
      let found=false;
      for(let j=0;j<m;j++) {
        const sl=getActionSlot(i,j);
        if(sl===-1)continue;
        let exits=false;
        if(typeof sl==='number') {
          if(cLen[sl]<0)continue;
          const off=cOff[sl], end=off+cLen[sl];
          for(let idx=off;idx<end;idx++){ const k=cTo[idx]; if(rank[k]&&rank[k]<=pass){exits=true;break;} }
        } else {
          for(const k of sl.dest.keys()){ if(rank[k]&&rank[k]<=pass){exits=true;break;} }
        }
        if(exits){rank[i]=pass+1;policy[i]=j;changed=found=true;break;}
      }
      if(!found&&i!==white&&rank[white]&&rank[white]<=pass) {
        rank[i]=pass+1;policy[i]=RESET;changed=true;
      }
    }
    if(!changed)break;
  }
  const hasWhite=rank[white]>0;
  let safeMask=null;
  if(hasWhite) {
    // Initialize an acyclic proper policy from white -> done with RESET everywhere else
    // so iteration 0 never starts in a slow-converging Chaos/Annul retry loop.
    const nextRankStep=new Int32Array(n).fill(-1);
    const bestAction=policy.slice();
    for(let i=0;i<n;i++) {
      if(rank[i]===1) continue;
      policy[i]=RESET;
    }
    let cur=white, guard=0;
    while(cur>=0 && rank[cur]>1 && guard++<64) {
      const j=bestAction[cur];
      if(j<0) break;
      policy[cur]=j;
      const sl=getActionSlot(cur,j);
      let next=-1;
      if(typeof sl==='number' && sl>=0 && cLen[sl]>0) {
        const off=cOff[sl], end=off+cLen[sl];
        for(let idx=off;idx<end;idx++){ const k=cTo[idx]; if(rank[k]>0 && rank[k]<rank[cur]){ next=k; break; } }
      } else if(sl && typeof sl==='object') {
        for(const k of sl.dest.keys()){ if(rank[k]>0 && rank[k]<rank[cur]){ next=k; break; } }
      }
      if(next<0 || nextRankStep[next]>=0) break;
      nextRankStep[cur]=next;
      cur=next;
    }
  } else {
    // Greatest-fixed-point co-safety: retain all states that can stay inside the safe set
    // while reaching FINISHED/BUY with positive probability (allows Chaos/Annul retry cycles, rejects dead-ends).
    const alive=new Uint8Array(n).fill(1);
    const goalReach=new Uint8Array(n);
    for(let iter=0;iter<64;iter++) {
      goalReach.fill(0);
      for(let i=0;i<n;i++) {
        if(!alive[i])continue;
        const s=states.get(i);
        if(done(s)||Number.isFinite(buy)) goalReach[i]=1;
      }
      for(let pass=0;pass<64;pass++) {
        let grew=false;
        for(const i of order) {
          tick();
          if(!alive[i]||goalReach[i])continue;
          for(let j=0;j<m;j++) {
            const sl=getActionSlot(i,j);
            if(sl===-1)continue;
            let allAlive=true, hitsReach=false, hasEdge=false;
            if(typeof sl==='number') {
              if(cLen[sl]<=0)continue;
              const off=cOff[sl], end=off+cLen[sl];
              for(let idx=off;idx<end;idx++){
                hasEdge=true; const k=cTo[idx];
                if(!alive[k]){allAlive=false;break;}
                if(goalReach[k]) hitsReach=true;
              }
            } else {
              for(const k of sl.dest.keys()){
                hasEdge=true;
                if(!alive[k]){allAlive=false;break;}
                if(goalReach[k]) hitsReach=true;
              }
            }
            if(hasEdge&&allAlive&&hitsReach){ goalReach[i]=1; grew=true; break; }
          }
        }
        if(!grew)break;
      }
      let pruned=false;
      for(let i=0;i<n;i++) if(alive[i]&&!goalReach[i]){ alive[i]=0; pruned=true; }
      if(!pruned)break;
    }
    rank.fill(0); policy.fill(UNSET);
    for(let i=0;i<n;i++) {
      if(!alive[i])continue;
      const s=states.get(i);
      if(done(s)){ rank[i]=1; policy[i]=FINISHED; }
      else if(Number.isFinite(buy)){ rank[i]=1; policy[i]=BUY; }
    }
    for(let pass=1;pass<=64;pass++) {
      let changed=false;
      for(const i of order) {
        tick();
        if(!alive[i]||rank[i])continue;
        for(let j=0;j<m;j++) {
          const sl=getActionSlot(i,j);
          if(sl===-1)continue;
          let allAlive=true, hitsRank=false, hasEdge=false;
          if(typeof sl==='number') {
            if(cLen[sl]<=0)continue;
            const off=cOff[sl], end=off+cLen[sl];
            for(let idx=off;idx<end;idx++){
              hasEdge=true; const k=cTo[idx];
              if(!alive[k]){allAlive=false;break;}
              if(rank[k]) hitsRank=true;
            }
          } else {
            for(const k of sl.dest.keys()){
              hasEdge=true;
              if(!alive[k]){allAlive=false;break;}
              if(rank[k]) hitsRank=true;
            }
          }
          if(hasEdge&&allAlive&&hitsRank){ rank[i]=pass+1; policy[i]=j; changed=true; break; }
        }
      }
      if(!changed)break;
    }
    safeMask=alive;
  }
  if(!rank[start] || (hasWhite && policy.some(j=>j===UNSET))) fail('UNREACHABLE','No verified way to finish all goals with the allowed materials.');
  for(let i=0;i<n;i++) if(!rank[i]) values[i]=Infinity;
  let X=0;
  const effectivePasses = Math.max(evaluatePasses, 60000);
  const pKind=new Int8Array(n), pBase=new Float64Array(n), pInv=new Float64Array(n);
  const pSlot=new Int32Array(n), pDyn=new Array(n), activeIdx=new Int32Array(n);
  function evaluate() {
    const score = next => { const k=states.idOf(next); return k>=0?values[k]:Infinity; };
    let activeCount=0;
    for(let idx=0;idx<n;idx++) {
      const i=order[idx], p=policy[i];
      pDyn[i]=null; pSlot[i]=-1;
      if(!rank[i]||p===UNSET){ pKind[i]=-1; a[i]=Infinity; b[i]=0; continue; }
      if(p===FINISHED){ pKind[i]=0; a[i]=0; b[i]=0; continue; }
      if(p===BUY){ pKind[i]=1; a[i]=buy; b[i]=0; continue; }
      if(p===RESET){ pKind[i]=2; a[i]=resetCost(states.get(i)); b[i]=1; continue; }
      const sl=getActionSlot(i,p,score);
      if(sl===-1) return false;
      if(typeof sl==='number') {
        if(cLen[sl]<0) return false;
        pKind[i]=3; pBase[i]=actions[p].cost+clicked; pInv[i]=cInv[sl]; pSlot[i]=sl;
      } else {
        const sz=sl.dest.size, to=new Int32Array(sz), pr=new Float64Array(sz);
        let k0=0;
        for(const [k,prb] of sl.dest){ if(safeMask&&!safeMask[k])return false; to[k0]=k; pr[k0]=prb; k0++; }
        pKind[i]=4; pBase[i]=sl.cost; pInv[i]=sl.invStay; pDyn[i]=[to,pr];
      }
      activeIdx[activeCount++]=i;
    }
    for(let pass=0;pass<effectivePasses;pass++) {
      if((pass&31)===0) tick();
      let error=0;
      for(let idx=0;idx<activeCount;idx++) {
        if((idx&1023)===0) tick();
        const i=activeIdx[idx], kind=pKind[i];
        let na=0, nb=0;
        if(kind===3) {
          const sl=pSlot[i], off=cOff[sl], end=off+cLen[sl];
          let A=0, B=0;
          for(let e=off;e<end;e++){ const k=cTo[e], prb=cProb[e]; A+=prb*a[k]; B+=prb*b[k]; }
          na=(pBase[i]+A)*pInv[i]; nb=B*pInv[i];
        } else {
          const [to, pr]=pDyn[i];
          let A=0, B=0;
          for(let e=0;e<to.length;e++){ const k=to[e], prb=pr[e]; A+=prb*a[k]; B+=prb*b[k]; }
          na=(pBase[i]+A)*pInv[i]; nb=B*pInv[i];
        }
        const ea=Math.abs(a[i]-na)/Math.max(1,Math.abs(na)), eb=Math.abs(b[i]-nb);
        if(ea>error) error=ea;
        if(eb>error) error=eb;
        a[i]=na; b[i]=nb;
      }
      if(error<1e-8) {
        if(hasWhite) {
          if(b[white]>=1-EPS) return false;
          X=a[white]/(1-b[white]);
          if(!Number.isFinite(X)) return false;
        } else {
          X=0;
        }
        for(let i=0;i<n;i++) values[i]=rank[i]?(a[i]+b[i]*X):Infinity;
        return true;
      }
    }
    return false;
  }
  if(warmPolicy && warmPolicy.length===n) {
    const fresh=policy.slice();
    for(let i=0;i<n;i++) if(rank[i] && warmPolicy[i]>=0 && warmPolicy[i]<m && policy[i]!==FINISHED) policy[i]=warmPolicy[i];
    if(!evaluate()){ policy.set(fresh); a.fill(0); b.fill(0); values.fill(0); for(let i=0;i<n;i++) if(!rank[i]) values[i]=Infinity; }
  }
  // Precompute exact Chaos -> Exalt(floor, -1, 1) lookup indices for zero-overhead Bellman pruning when hasWhite.
  const chaosExaltFloor = new Int32Array(m).fill(-1);
  if(hasWhite) {
    for(let j=0;j<m;j++) {
      const a=actions[j];
      if(a.kind==='chaos' && plainExaltByFloor.has(a.floor||0)) chaosExaltFloor[j]=plainExaltByFloor.get(a.floor||0);
    }
  }
  const exaltExpVal = new Map();
  let settled=false;
  for(let iteration=0;iteration<maxRounds;iteration++) {
    if(!evaluate()) fail('NO_CONVERGENCE','This craft could not be priced reliably. Try fewer goals.');
    if(hasWhite && plainExaltByFloor.size) {
      for(const [, ej] of plainExaltByFloor) {
        let arr = exaltExpVal.get(ej);
        if(!arr) { arr = new Float64Array(n); exaltExpVal.set(ej, arr); }
        arr.fill(-1);
        for(let u=0;u<n;u++) {
          if(!rank[u] || (stFlags[u]&64)===0 || (stFlags[u]&1)!==0) continue;
          const sl = getActionSlot(u, ej);
          if(typeof sl==='number' && sl>=0 && cLen[sl]>0) {
            const off=cOff[sl], end=off+cLen[sl];
            let sVal=0;
            for(let e=off;e<end;e++) sVal+=cProb[e]*values[cTo[e]];
            // Note: cInv accounts for self-loop; recover true E[V(next)] including stay*values[u]
            const stayP = 1 - 1 / cInv[sl];
            arr[u] = sVal + stayP * values[u];
          }
        }
      }
    }
    let changes=0;
    const next=policy.slice();
    for(const i of order) {
      tick();
      if(!rank[i]||policy[i]===FINISHED)continue;
      const s=states.get(i);
      let chosen=policy[i], best=values[i];
      if(hasWhite&&i!==white&&resetCost(s)+X<best-EPS){chosen=RESET;best=resetCost(s)+X;}
      if(buy<best-EPS){chosen=BUY;best=buy;}
      for(let j=0;j<m;j++){
        if(!actionMaybeLegal(i,j))continue;
        if(actions[j].cost+clicked>=best-EPS)continue;
        const ej=chaosExaltFloor[j];
        if(ej>=0) {
          const a=actions[j];
          if(a.whittle && (stFlags[i]&1)!==0) continue;
          const sl=s.slots, r=s.rarity;
          const cand=[];
          for(let k=0;k<sl.length;k++) {
            const c=sl[k];
            if((c&LOCK) || (a.side>=0 && problem.model.rows[c&ID].side!==a.side)) continue;
            cand.push(k);
          }
          if(!cand.length) continue;
          let picked=cand;
          if(a.whittle && cand.length>1) {
            let low=1e9;
            for(const k of cand){ const lv=problem.model.rows[sl[k]&ID].level; if(lv<low) low=lv; }
            picked=cand.filter(k=>problem.model.rows[sl[k]&ID].level===low);
          }
          const eArr=exaltExpVal.get(ej);
          let sumU=0, allReady=true;
          for(const k of picked) {
            const without=sl.filter((_,idx)=>idx!==k);
            const uId=states.idOf({rarity:r,slots:without});
            if(uId<0 || eArr[uId]<0){ allReady=false; break; }
            sumU+=eArr[uId];
          }
          if(allReady) {
            const qRaw=a.cost+clicked+sumU/picked.length;
            if(qRaw>=values[i]-Math.max(EPS,Math.abs(values[i])*1e-11)) continue;
          }
        }
        const x=sums(i,j,k=>[values[k],0],safeMask)?.[0];
        if(x!=null&&x<best-Math.max(EPS,Math.abs(best)*1e-11)){chosen=j;best=x;}
      }
      if(chosen!==policy[i]){next[i]=chosen;changes++;}
    }
    if(!changes){settled=true;break;}
    policy.set(next);
  }
  if(!settled) fail('NO_CONVERGENCE','This craft could not be priced reliably. Try fewer goals.');
  if(cMap) cMap.clear();
  const worth=i=>hasWhite&&rank[i]?Math.max(0,base+X-values[i]):null;
  return { ...problem,policy,a,b,values,X,hasWhite,worth,sums,stats:tick.stats?.() };
}

function solveCraft(request, options={}) {
  const coarse=options.coarse===true;
  let prune=options.prune;
  if(prune==null && Number.isFinite(options.coarseX)) prune=options.coarseX+request.basePrice;
  const problem=createProblem(request,{...options,coarse,prune});
  if(problem.terminal) {
    const policy=new Int32Array(problem.states.size).fill(UNSET);
    const values=new Float64Array(problem.states.size).fill(Infinity);
    policy[problem.start]=FINISHED;values[problem.start]=0;
    return {...problem,policy,values,X:0,worth:()=>null,stats:problem.tick.stats?.()};
  }
  return solvePolicy(problem,options);
}

function actionLabel(action) {
  const prep = (action.items || []).map(x => `${x.count}x ${x.name}`);
  return [action.name || action.kind, ...(action.omens || []), ...prep].filter(Boolean).join(' + ');
}

function policyEdges(solution,i) {
  const {states,policy,white,buy,resetCost,actions,visit}=solution;
  const p=policy[i],s=states.get(i);
  if(p===FINISHED) return [];
  if(p===BUY) return [{to:-1,p:1,cost:buy,materials:[],click:'Buy finished'}];
  if(p===RESET) return [{to:white,p:1,cost:resetCost(s)-solution.clicked,
    gross:solution.base,reset:true,materials:[],click:'Start over'}];
  const action=actions[p],edges=new Map();
  if(!action || !visit(s,action,(next,mass)=>{
    const to=states.idOf(next); edges.set(to,(edges.get(to)||0)+mass);
  }, next=>solution.values[states.idOf(next)]??Infinity) || edges.has(-1)) {
    fail('UNVERIFIED_TRANSITION','That next result was not verified in this plan.');
  }
  return [...edges].map(([to,p])=>({to,p,cost:action.cost,materials:action.materials,click:actionLabel(action)}));
}

function exactStep(solution, state, stateId) {
  const { states,model,actions,values,clicked,X,buy,done,resetCost,hasWhite }=solution;
  if(done(state))return {p:FINISHED,value:0,edges:[]};
  let work=0;
  const tick=()=>{if(++work>35000)fail('REPLAN_REQUIRED','There are too many exact next results. Make a new plan for this item.');};
  const scored=[];
  if(hasWhite!==false&&(state.rarity!==0||state.slots.length))scored.push({p:RESET,value:resetCost(state)+X,edges:[],key:[0,0,0,0]});
  if(Number.isFinite(buy))scored.push({p:BUY,value:buy,edges:[],key:[0,0,0,0]});
  const mask=hitMask(model,state.slots);
  for(const [p,action] of actions.entries()) {
    const dest=new Map();
    let mass=0,unsupported=false,stay=0,cost=action.cost+clicked,risk=0;
    try{
      const legal=transition(model,state,action,(next,probability)=>{
        const to=states.idOf(next);
        mass+=probability;
        // In the compressed model a matching bucket is not an actual self-loop.
        // Price a repeated bucket at its solved value, not as a free retry.
        if(to<0 || !Number.isFinite(values[to])){unsupported=true;return;}
        dest.set(to,(dest.get(to)||0)+probability);
        if(to===stateId&&!model.compact) stay+=probability;
        else cost+=probability*values[to];
        if((hitMask(model,next.slots)&mask)!==mask)risk+=probability;
      }, { exact:true,tick,value:next=>values[states.idOf(next)]??Infinity });
      if(!legal||unsupported||Math.abs(mass-1)>1e-8||stay>=1-EPS)continue;
    }catch(error) {
      if(error.code==='REPLAN_REQUIRED')break;
      throw error;
    }
    scored.push({p,value:cost/(1-stay),edges:[...dest].map(([to,p])=>({to,p})),
      key:[new Set(action.materials.map(x=>x.name)).size,Number(action.thin||action.check.length>0),risk,(action.name?1:0)+action.omens.length]});
  }
  if(!scored.length)fail('REPLAN_REQUIRED','This exact item was not covered by the plan. Refresh it before crafting.');
  const minimum=Math.min(...scored.map(x=>x.value));
  const shortlist=scored.filter(x=>x.value<=minimum+Math.max(EPS,minimum*.005));
  shortlist.sort((x,y)=> {
    for(let i=0;i<x.key.length;i++) if(x.key[i]!==y.key[i])return x.key[i]-y.key[i];
    return x.value-y.value||x.p-y.p;
  });
  return {...shortlist[0],limited:work>35000};
}
function rootDecision(solution,state=solution.root,i=solution.start) {
  const initial=state===solution.root&&i===solution.start;
  if(initial&&solution.initialDecision)return solution.initialDecision;
  const result=exactStep(solution,state,i);
  if(result.limited) fail('REPLAN_REQUIRED','There are too many exact next results. Make a new plan for this item.');
  if(initial)solution.initialDecision=result;
  return result;
}

// Match the recommended card for step zero, including Omens, then follow
// the solved continuation policy. Do not carry this into IPC or disk cache.
function firstTrialEdges(solution) {
  if (!solution.request.item||!solution.model.compact) return null;
  const root=rootDecision(solution), action=solution.actions[root.p];
  if(root.p===FINISHED)return [];
  if(root.p===BUY)return [{to:-1,p:1,cost:solution.buy,materials:[],click:'Buy finished'}];
  if(root.p===RESET)return [{to:solution.white,p:1,cost:solution.resetCost(solution.root)-solution.clicked,
    gross:solution.base,reset:true,materials:[],click:'Start over'}];
  return root.edges.map(edge=>({...edge,cost:action.cost,materials:action.materials,
    click:actionLabel(action)}));
}

function stepCard(solution,item) {
  const { model,states,policy,actions,values,start,base,X,cap }=solution;
  const actual=item ? rootState(model,item):solution.request.item ? solution.root : null;
  if(actual&&solution.done(actual)){
    return { click:{use:'Finished',omens:[],cost:0},chance:{kind:'target',hit:0,kept:0,basis:model.basis},
      if_miss:[],remaining:{average:0},worth:null,stop:false,sell_above:null,buy_below:null,buy_half_below:null,
      insideBudgetLimit:Number.isFinite(cap)?cap:null,why:'All your goals are already on this item.',
      flags:[],coverageNote:null,whittling:null,budgetWarning:null };
  }
  const i=actual?states.idOf({rarity:actual.rarity,slots:model.canonical(actual.slots)}):start;
  if(i<0) fail('REPLAN_REQUIRED','This item differs from the solved plan. Refresh the plan for its exact modifiers.');
  const state=actual||states.get(i);
  const exact=actual&&model.compact ? rootDecision(solution,state,i) : null;
  const p=exact?.p??policy[i], action=actions[p], current=hitMask(model,state.slots), total=exact?.value??values[i];
  const worth=solution.hasWhite===false?null:Math.max(0,base+X-total);
  const odds={hit:0,kept:0};
  const losses=new Map();
  if(action) for(const edge of (exact?exact.edges:policyEdges(solution,i))){
    const nextState=states.get(edge.to),next=hitMask(model,nextState.slots);
    const nextChoice=policy[edge.to];
    if((next&~current)!==0){
      odds.hit+=edge.p;
      if(nextChoice!==RESET&&nextChoice!==BUY) odds.kept+=edge.p;
    } else {
      const branch={ share:edge.p,item:countBits(next)+' of '+model.goals.length+' goals',
        next:nextChoice===RESET?'Start over':nextChoice===BUY?'Buy finished':nextChoice===FINISHED?'Finished':
          actions[nextChoice]?.name||actions[nextChoice]?.where||'Review this item',worth:solution.worth(edge.to) };
      const key=branch.item+'|'+branch.next;
      const prior=losses.get(key);
      if(prior){prior.worth=(prior.worth*prior.share+branch.worth*edge.p)/(prior.share+edge.p);prior.share+=edge.p;}
      else losses.set(key,branch);
    }
  }
  const bans=new Set((Array.isArray(solution.request.bans)?solution.request.bans:[]).map(name=>String(name).toLowerCase()));
  const priced=Object.keys(solution.request.prices||{}).filter(name=>!bans.has(name.toLowerCase()));
  const missingRules=priced.some(name=>
    (/Essence|Alloy/i.test(name)&&!model.materialRules.some(x=>x.material===name))||
    (/\b(?:Jawbone|Rib|Collarbone|Cranium)\b/i.test(name)&&!model.revealRows.some(rows=>rows.length))||
    (/Omen of Catalysing Exaltation/i.test(name)&&!model.catalystRules.length)||
    (/^Bloodvial of /i.test(name)&&!model.bloodforgedRules?.some(x=>x.vial===name)));
  const coverageNote=missingRules?'Some priced materials have no verified result for this item and were not compared.':null;
  const bloodForge=action?.kind==='forge'&&state.slots.some(s=>s&BLOOD);
  const flags=[...new Set(['estimate',...(coverageNote?[coverageNote]:[]),...(model.compact?['later unwanted modifiers are grouped']:[]),...(action?.check||[]),...(bloodForge?['U14']:[]),...(action?.thin?['thin market']:[])])];
  if(model.basis==='community'||model.basis==='mixed estimates') flags.push('Actual cost could be about half or three times as much.');
  const toIgnore=p===RESET||p===BUY;
  const materialThreshold=total-(p!==RESET&&p!==BUY&&p!==FINISHED?solution.clicked:0);
  const directionOnly=p!==FINISHED&&model.basis==='equal'&&model.goals.length>=5;
  return {
    click: action?{use:action.name||(action.kind==='reveal'?'Reveal the hidden modifier':'Finish the marked modifier'),
      omens:action.omens,items:action.items||[],prep:(action.items||[]).map(x=>`${x.count}x ${x.name}`),
      ...(action.lord?{lord:action.lord,side:action.side}:{}),
      cost:action.cost,where:action.where||'inventory'}:
      {use:p===RESET?'Start over':p===BUY?'Buy finished':'Finished',omens:[],items:[],prep:[],cost:p===RESET?base:p===BUY?solution.buy:0},
    chance: bloodForge?{kind:'target',hit:null,kept:null,basis:'unknown',equalNoPercent:true}:{kind:'target',...odds,basis:model.basis},
    if_miss:[...losses.values()].sort((a,b)=>b.share-a.share).slice(0,3).map(row=>directionOnly?{...row,worth:null}:row),
    remaining:{average:directionOnly?null:Math.max(0,materialThreshold)}, worth:directionOnly?null:worth,
    stop:p===RESET||(!toIgnore&&p!==FINISHED&&state.rarity!==0&&worth!==null&&worth<=1e-8), sell_above:directionOnly?null:worth, buy_below:directionOnly?null:total,buy_half_below:directionOnly?null:worth,
    insideBudgetLimit:Number.isFinite(cap)?cap:null,
    why:p===FINISHED?'All your goals are already on this item.':p===RESET?'Starting with a new base costs less than clearing this one.':
      p===BUY?'Buying the finished item costs less than continuing.':'This click had the lowest average remaining cost among the verified options.',
    flags, coverageNote, whittling: action?whittleProof(model,state,action):null,
    budgetWarning: directionOnly?'Direction only. No reliable price for this many goals.':null,
  };
}

module.exports={ MEMORY_LIMIT,StateTable,makeBudget,createProblem,solvePolicy,solveCraft,policyEdges,stepCard,
  exactStep,firstTrialEdges,RESET,FINISHED,BUY };
